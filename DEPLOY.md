# Guía de despliegue — 381 Studios Galerías

> **Este es el runbook del dueño original** (dominio `381studios.ar`, su cuenta de Cloudflare y su base de datos). **Si hacés tu propia copia (fork), no uses este archivo: seguí [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)** ([English](docs/SELF-HOSTING.en.md)).

Todo se hace desde el navegador: **nunca necesitás compilar ni instalar nada en tu PC**. El despliegue lo hace GitHub Actions.

## 0. Qué vas a necesitar

- Cuenta de **Cloudflare** con el dominio `381studios.ar` (el DNS ya está ahí).
- Cuenta de **Google** (la misma donde está tu Drive) y cuenta de **GitHub** con este repositorio.
- **Google Drive para escritorio** y **Capture One** (solo para el paso 7).

**Costo:** todo es gratis (Cloudflare Workers, D1, R2, Access hasta 50 usuarios, Google Cloud sin facturación). **Workers Paid (USD 5/mes)** solo hace falta si la sincronización choca con los límites del plan gratis (ver Problemas comunes).

Los valores se guardan como **secrets de GitHub**: en el repositorio, **Settings → Secrets and variables → Actions → New repository secret**. Nunca los pegues en el código.

## 1. Google Cloud (acceso a Drive)

1. Entrá a <https://console.cloud.google.com> y creá un proyecto (por ej. "381studios").
2. **APIs y servicios → Biblioteca** → **Google Drive API** → **Habilitar**.
3. Abrí **Google Auth Platform** (menú ☰ → Google Auth Platform) y completá:
   - **Branding:** nombre de la app `381 Studios Galerías`, tu email de soporte y de contacto.
   - **Audience (Público):** tipo **External**. Tocá **Publish app → In production**. (Sin verificar: Google muestra el aviso "app no verificada". Es normal para uso personal.)
   - **Data Access (Acceso a los datos):** **Add or remove scopes** → agregá `https://www.googleapis.com/auth/drive.readonly` y guardá.
   - **Clients (Clientes):** **Create client** → tipo **Web application**. En **Authorized redirect URIs** poné exactamente:
     `https://gallery.381studios.ar/admin/google/callback`
4. Copiá el **Client ID** y el **Client secret**.
5. En GitHub, creá los secrets `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.

**Verificá:** la app figura "In production" y el cliente tiene la URI de redirección.

## 2. Cloudflare Access (login del admin)

1. Cloudflare → **Zero Trust** → **Access controls** → **Applications**. Si es la primera vez, te pide un **team name** (por ejemplo `381studios`) y un plan: elegí **Free** (hasta 50 usuarios). Tu **team domain** es `<equipo>.cloudflareaccess.com`.
2. **Create new application** → **Self-hosted and private**. Nombre: `381 Galerías Admin`.
3. **Add public hostname**: subdominio `gallery`, dominio `381studios.ar` (desplegable), path `admin`. Volvé a tocar **Add public hostname** para un segundo: `gallery` / `381studios.ar` / path `api/admin`. Agregá un tercero: `gallery` / `381studios.ar` / path `admin.data` (lo usa la app al navegar a "Galerías" sin recargar). Los tres en **la misma aplicación**.
4. **Access policies** → crear una nueva: nombre `Solo yo`, acción **Allow**, regla **Include → Emails** = tu email. (Todo lo demás queda denegado por defecto.)
5. Autenticación: las organizaciones nuevas usan **Cloudflare** como método de login (entrás con tu cuenta de Cloudflare); no hace falta configurar nada más. Usá en la policy (paso 4) y en `ADMIN_EMAIL` el **mismo email de tu cuenta de Cloudflare**. Opcional: para entrar con un código por email, agregá **One-time PIN** en **Zero Trust → Integrations → Identity providers → Add new identity provider**.
6. **Session Duration**: 24 horas → **Create**.
7. En la lista, **Configure** en `381 Galerías Admin` → pestaña **Basic information** → copiá el **Application Audience (AUD) Tag**.
8. En GitHub, creá los secrets:
   - `ADMIN_EMAIL`: tu email (el mismo de la policy).
   - `ACCESS_TEAM_DOMAIN`: `<equipo>.cloudflareaccess.com` (sin `https://`).
   - `ACCESS_AUD`: el AUD tag.

> El JavaScript del admin **no es público**: vive en `/admin-assets/`, y el Worker solo lo entrega si tu sesión de Access es válida (usa la cookie `CF_Authorization`, que el navegador manda a todo el dominio). **No hace falta agregar ningún path nuevo en Access** para esto; los tres paths de arriba no cambian. Lo que **no** se oculta: los nombres de las rutas del admin y de sus archivos (visibles en `/__manifest` y en `assets/manifest-*.js`); solo el código y el diccionario de textos del admin están protegidos. El diccionario del admin tampoco se envía a quien no sea admin verificado (ni en `/admin.data` ni en la página 401). `pnpm run deploy` corre `check:bundles` después del build y aborta si algo del admin quedó fuera de `/admin-assets/`.

> **Nunca** cargues `ALLOW_DEV_ADMIN` (desactiva el login del admin). Si existiera en producción, el workflow Setup lo borra y avisa.

## 3. Token de API de Cloudflare

1. Cloudflare → ícono de perfil → **My Profile → API Tokens → Create Token → Create Custom Token**.
2. Permisos exactos:
   - **Account → Workers Scripts → Edit**
   - **Account → D1 → Edit**
   - **Account → Workers R2 Storage → Edit**
   - **Account → Account Settings → Read**
   - **Zone → Workers Routes → Edit**
   - **Zone → DNS → Edit**
   - **Zone → Zone → Read**
3. **Account Resources:** Include → tu cuenta. **Zone Resources:** Include → Specific zone → `381studios.ar`.
4. Creá el token y copialo (se muestra una sola vez).
5. **Account ID:** Cloudflare → **Workers & Pages** → **Account details** (o la barra lateral derecha) → copiá el Account ID.
6. En GitHub, creá los secrets `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`.

## 4. Ejecutar Setup

1. En GitHub, pestaña **Actions → Setup → Run workflow** (rama `main`).
2. El workflow: corre las verificaciones, crea la base D1 y el bucket R2 si faltan, escribe el `database_id` en `wrangler.jsonc` (commit "Set D1 database id" del bot), despliega (migraciones + build) y recién después carga los secrets.
3. Abrí la ejecución y leé el **resumen de secrets** (solo nombres): `present`, `created`, `uploaded` o `MISSING`. Si falta alguno, agregalo como secret de GitHub y **volvé a ejecutar Setup**.

Es seguro repetirlo: los secretos aleatorios (`SESSION_SECRET`, `DOWNLOAD_SECRET`, `TOKEN_KEY`) se generan solo la primera vez y nunca se regeneran (hacerlo cerraría las sesiones y obligaría a reconectar Google). Los de los pasos 1–2 se vuelven a cargar en cada Setup si están definidos en GitHub.

**Verificá:** abrí <https://gallery.381studios.ar>: debe verse la página con el logo (el predeterminado; se cambia desde **Ajustes → Logo** en `/admin/setup`, sin tocar el código). El Worker no responde en `workers.dev` a propósito.

## 5. Ajustes de seguridad del dominio (una sola vez)


En el panel de Cloudflare, dominio `381studios.ar`:

| Dónde | Qué |
|---|---|
| SSL/TLS → Edge Certificates | **Always Use HTTPS**: activado. **HSTS**: activado (max-age 6 meses, incluir subdominios). Dejá "preload" apagado salvo que estés seguro. |
| Speed → Optimization (o Content Optimization) | **Rocket Loader**: apagado. |
| Scrape Shield | **Email Address Obfuscation**: apagado. |
| Web Analytics / Zaraz | No los actives para este subdominio. |

Por qué: la app envía una política de seguridad (CSP) que solo permite sus propios scripts. Rocket Loader, la ofuscación de emails, Zaraz y la analítica automática inyectan scripts propios de Cloudflare y el navegador los bloquearía (la galería podría no funcionar bien).

## 6. Primer uso

1. Abrí `https://gallery.381studios.ar/admin`. Cloudflare Access te pide tu email y te manda un código; ingresalo.
2. **Ajustes → Conectar Google**. Va a aparecer "Google no verificó esta app": tocá **Avanzado → Ir a 381 Studios Galerías (no seguro)** y aceptá el permiso de solo lectura.
3. Pegá el **link de la carpeta `381studios`** de Drive y **Guardar carpeta**.
4. **Sincronizar ahora**. Las galerías aparecen como borradores.
5. Abrí una galería → **Publicar** → en **Compartir** copiá el link o descargá/imprimí el QR.

**Verificá:** el link público (`https://gallery.381studios.ar/<slug>`) abre la galería en una ventana de incógnito.

## 7. Capture One y Drive para escritorio


Creá hasta seis recetas de proceso (las dos con marca de agua son opcionales) (Process Recipes), todas habilitadas, formato **JPEG**, perfil **sRGB**:

| Receta (carpeta) | Tamaño | Calidad sugerida | Notas |
|---|---|---|---|
| `high-res` | 2048 px lado largo | 90 | obligatoria |
| `web` | 1200 px lado largo | 85 | |
| `ig` | 1080 px lado largo | 85 | opcional (sin ella no hay descarga Instagram) |
| `thumb` | 600 px lado largo | 75 | grilla |
| `preview-wm` | 2048 px lado largo | 90 | con marca de agua; opcional, es lo que se ve en galerías en modo Prueba |
| `thumb-wm` | 600 px lado largo | 75 | con marca de agua; opcional, grilla de las galerías en modo Prueba (sin ella la grilla usa `preview-wm`, más pesada) |

**Ubicación de salida (Output Location)** de cada receta: elegí la carpeta `381studios` dentro de Drive para escritorio, y en **Sub Folder** escribí `[Session Name]` seguido de `/` y el nombre de la receta, por ejemplo `[Session Name]/high-res`. En Capture One el token se inserta con el botón de tokens (**Formatear**) junto al campo. Resultado: `…/381studios/<Sesión>/high-res`, `…/381studios/<Sesión>/web`, etc.

- **Sets:** para dividir una galería en secciones, usá una subcarpeta con el mismo nombre dentro de cada receta (`high-res/Ceremonia`, `web/Ceremonia`…). Los archivos sueltos van a "Highlights".
- Los **nombres de archivo deben ser idénticos en todas las recetas** (solo cambia la extensión si hace falta): así la app une cada foto con sus tamaños.
- Con todas las recetas habilitadas, un solo "Procesar" genera todo.

**Drive para escritorio:** sincronizá `Mi unidad/381studios` (modo espejo o streaming, ambos sirven). **Verificá:** la carpeta de la sesión aparece en drive.google.com con las subcarpetas de las recetas.

## 8. Actualizar la app

- **Cambios de código:** al hacer merge a `main`, el workflow **Deploy** despliega solo (corre lint, tipos, build y tests en paralelo; si todo pasa, aplica migraciones nuevas y publica el mismo build que se probó, sin recompilar; para revertir este comportamiento, revertí el commit del workflow). Si todavía no corriste Setup, Deploy avisa "Run the Setup workflow first" y no hace nada.
- **Cambiar un secret** (por ej. rotar el secreto de Google): actualizalo en GitHub y volvé a ejecutar **Setup**.

### Después del deploy de T7.3: pasar las imágenes guardadas al prefijo del estudio (una sola vez)

Desde T7.3 la app guarda todas las imágenes y logos en `t/<id del estudio>/...` dentro del bucket de R2. Las imágenes que ya estaban (sin prefijo) **siguen funcionando** mientras tanto: el sitio busca primero la ubicación nueva y, solo para el estudio original, también la vieja. La app nunca escribe en la ubicación vieja. Cuando quieras, pasá lo viejo a lo nuevo, **sin consola**, desde **Ajustes** (`/admin/setup`) → **"Mantenimiento: archivos de la versión anterior"** (solo se muestra en el estudio original):

1. **Paso 1: copiar archivos.** Tocá el botón; la página sigue sola de a tandas (no borra nada). Repetí **hasta que el resumen diga "Pendientes (con error): 0"** (si queda algún pendiente por un error de R2, volvé a tocar "Paso 1": es seguro repetirlo, lo que ya está copiado se salta).
2. **Revisá el sitio:** abrí una galería, una portada y el logo (admin y público): todo debe verse igual. Las imágenes se sirven de la copia nueva.
3. **Paso 2: borrar los archivos viejos ya copiados.** Marcá la casilla y tocá el botón. Solo borra un archivo viejo si su copia nueva existe y es idéntica: mismo tamaño, mismo contenido (etag), mismos metadatos y mismo tipo. Lo demás se conserva y se cuenta aparte. También sigue sola hasta el final y es seguro repetirla.

**Qué significa cada contador** (el resultado final de cada paso):

- Paso 1: *copiados* (nuevos), *ya estaban* (la copia ya existía; nunca se pisa), *con error* (pendientes: repetí el paso 1) y ***requieren atención*** (existe una copia nueva de un logo que no tiene la versión correcta: se deja como está y el archivo viejo se conserva; volvé a subir el logo desde Ajustes).
- Paso 2: *borrados*; *sin copia todavía* (hacé el paso 1); ***copia distinta*** (la copia no coincide en tamaño, contenido, metadatos o tipo); ***no comparables*** (la copia es de varias partes y no se puede verificar por contenido: nunca se confía solo en el tamaño); *con error*.
- **Confiá en el paso 2 solo cuando "copia distinta", "no comparables" y "con error" sean 0** (y "requieren atención" del paso 1 también 0). Si no, esos archivos viejos simplemente se quedan: el sitio sigue funcionando con ellos.

Los archivos viejos que ya no usa ninguna foto (huérfanos) no se copian: los limpia "Buscar archivos huérfanos" (mismo bloque de Mantenimiento). Si algo falla a medio camino no se pierde nada: el sitio sigue leyendo la ubicación vieja hasta que borres.

## 9. Problemas comunes

| Síntoma | Causa y solución |
|---|---|
| Setup/Deploy falla con "Authentication error" o error 10000 | Al token le falta algún permiso. Revisá los siete del paso 3 (en especial **D1 Edit**, **Workers R2 Storage Edit** y **Account Settings Read**) y que el Account ID sea el correcto. |
| Error de dominio personalizado / "DNS record already exists" / "already has externally managed DNS records" | Ya hay un registro DNS para `session`. En Cloudflare → DNS → Records de `381studios.ar`, borrá el registro `session` y volvé a ejecutar Setup o Deploy. Comprobá también que el token tenga **Workers Routes Edit** y **DNS Edit** sobre la zona. |
| Deploy muestra "Run the Setup workflow first" | Todavía no se ejecutó Setup (el `database_id` es el de relleno). Actions → Setup → Run workflow. |
| Setup termina con secrets `MISSING` | Faltan secrets de GitHub (pasos 1 y 2). Agregalos y volvé a ejecutar Setup. |
| "Google no verificó esta app" | Es normal. **Avanzado → Ir a…**. Confirmá que la app esté "In production". |
| La sincronización dice "no root folder" / "Primero elegí una carpeta raíz" | Falta pegar el link de la carpeta `381studios` en Ajustes y guardar. Comprobá que sea la carpeta de tu cuenta conectada. |
| Access entra en bucle o da 403 | `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN` o `ADMIN_EMAIL` incorrectos (o email distinto al de la policy). Corregí el secret de GitHub y ejecutá Setup. Las rutas `admin` y `api/admin` deben estar bajo Access. |
| El admin carga sin estilos/funciones o la consola muestra 404 en `/admin-assets/...` | La sesión de Access venció (la cookie `CF_Authorization` expiró). Recargá `/admin` e iniciá sesión de nuevo. Para cualquiera que no sea el admin, esos archivos responden 404 a propósito. |
| Error al navegar entre páginas del admin pero no al recargar | Actualizá la app (ya se resolvió) / agregá el path `admin.data` en Access. |
| Las imágenes no se ven | Falta el bucket R2 (`381s-galleries-cache`): ejecutá Setup de nuevo. |
| "Fotos en caché: N / M" no llega a M | Es el precalentamiento: un cron de 1 minuto (gratis, no consume la cuota de Drive de los visitantes) copia miniaturas y vista chica de cada foto nueva a R2, hasta 20 fotos por minuto. Una galería nueva tarda unos minutos en quedar lista; mientras tanto la primera visita a cada foto carga desde Drive. Si no avanza, revisá que exista el cron `* * * * *` en Workers > Triggers (desde T7.6 es el único). |
| Error 429 / "rate limit" | Google limita las llamadas a Drive; esperá unos minutos y volvé a sincronizar. |
| Error de CPU o "too many subrequests" al sincronizar | Biblioteca muy grande para el plan gratis: pasá a **Workers Paid (USD 5/mes)**. La sincronización aborta sin dañar datos. |
| Setup falla en "Commit database id" (push rechazado) | Volvé a ejecutar Setup. Si sigue fallando, la protección de rama de `main` bloquea al bot: permití que `github-actions` haga push a `main` (o agregalo como excepción) y ejecutá Setup de nuevo. |
| Setup aparece como "cancelled" | Setup y Deploy comparten una cola (concurrency) y GitHub puede cancelar una ejecución pendiente cuando entra otra. Volvé a ejecutarlo. |
| Ver logs | Cloudflare → **Workers & Pages → 381s-galleries → Logs / Observability**. |

**Seguridad del repo:** los secrets de GitHub los pueden usar los workflows, así que solo vos deberías tener acceso de escritura al repositorio (cualquiera con escritura podría crear un workflow que los lea). Como refuerzo opcional, podés guardar los secrets en un **GitHub Environment** (Settings → Environments) con revisores requeridos y referenciarlo desde los workflows.

## 10. Copias de seguridad

- Los **originales y los tamaños** viven en tu Drive: la base solo guarda galerías, ajustes, visitas y favoritos.
- **D1 Time Travel** permite volver la base a cualquier momento de los últimos 7 días en Workers Free (30 días en el plan Paid): `npx wrangler d1 time-travel info DB`.
- El workflow **Deploy** imprime, antes de aplicar las migraciones, la cantidad de filas por tabla y el *bookmark* de Time Travel (paso informativo: nunca hace fallar el deploy). Si una migración sale mal, el rollback es `npx wrangler d1 time-travel restore DB --bookmark=<ese bookmark>`.
- **Sin terminal:** GitHub → **Actions → Backup database → Run workflow** imprime el bookmark y deja el `.sql` para descargar (7 días; solo en un repositorio privado); **Actions → Restore database** vuelve la base a un bookmark. Paso a paso en "Pasar a shots.ar", pasos 1 y "Volver la base atrás".
- **Alternativa para quien usa terminal** (exportar a un archivo; guardalo fuera del repositorio):

```sh
npx wrangler d1 export DB --remote --output backup.sql
```

## 11. Cambiar el subdominio

La web pública vive en `gallery.381studios.ar`. El host viejo `session.381studios.ar` sigue apuntando al Worker solo para redirigir (301) los links ya compartidos al host nuevo. Si hacés este cambio en una instalación existente, seguí este orden:

1. **Cloudflare Zero Trust → Access controls → Applications** → **Configure** en `381 Galerías Admin` → **Add public hostname** tres veces: `gallery` / `381studios.ar` con path `admin`, `api/admin` y `admin.data`. Dejá los de `session` hasta terminar el cambio; después los podés quitar.
2. **Google Auth Platform → Clients (Clientes)** → tu cliente **Web application** → **Authorized redirect URIs** → **Add URI**:
   `https://gallery.381studios.ar/admin/google/callback`
   (podés dejar la vieja hasta terminar).
3. **Google Auth Platform → Branding**: cambiá la página principal y el enlace de privacidad (`https://gallery.381studios.ar/privacy`) al host `gallery.`.
4. **Mergeá** el cambio a `main` para que corra **Deploy**. Cloudflare crea el dominio personalizado `gallery.381studios.ar` solo (el DNS y el certificado también).
5. Abrí `https://gallery.381studios.ar/admin`. Normalmente **no hace falta reconectar Drive**: el refresh token guardado no depende de la redirect URI (solo se usa al conectar). Si en **Ajustes** aparece "desconectado", tocá **Conectar Google** otra vez.

**Verificá:** `https://session.381studios.ar/<slug>` te lleva a `https://gallery.381studios.ar/<slug>`.

## Multi-cuenta: `TENANT_BASE_DOMAIN` (fase 7, todavía no se usa)

> **Requisito previo levantado (T7.2z):** la migración `0031_tenant_enforce.sql` quita los índices temporales `settings_key_idx` y `rate_limits_key_idx` (únicos por `key`) y el `DEFAULT` de `tenant_id` de todas las tablas. **Desde que `0031` está aplicada en producción** (el run de Deploy de ese commit en verde) ya se puede crear un segundo estudio en `tenants`; hasta entonces no lo hagas. Después de `0031`, cualquier `INSERT` que no nombre su estudio falla con `NOT NULL`.
>
> **Rollback de `0031`** (y de `0029`, que reconstruyen todas las tablas de datos): el run de **Deploy** imprime, antes de `migrations apply`, el *bookmark* de Time Travel y las filas por tabla (incluye `tenants` y `tenant_admins`). Para volver atrás: `npx wrangler d1 time-travel restore DB --bookmark=<el bookmark impreso en el run de Deploy>` (ventana de 7 días en Workers Free). Si el run falló a mitad de la migración (no está verificado que `wrangler` la aplique de forma atómica), **no la reintentes a ciegas**: `0031` empieza con `DROP TRIGGER` simples, así que un reintento falla de entrada y deja intactas las copias `_bak_*`; restaurá con el comando de arriba y volvé a correr Deploy. Antes de la primera vez conviene un `npx wrangler d1 export DB --remote --output backup.sql`.

La variable `TENANT_BASE_DOMAIN` (por ejemplo `shots.ar`) activa el modo multi-cuenta. **Ausente** = modo de un solo estudio, igual que hoy. Nunca la dejes vacía ni con espacios: una variable vacía es multi-cuenta sin dominio válido y **todo** host responde 404 (falla cerrado, no vuelve al modo de un estudio).

### Quién es admin de cada cuenta (T7.4)

Con `TENANT_BASE_DOMAIN` puesto, estar logueado en Access **no alcanza**: el email que Access verifica tiene que ser admin **del estudio del dominio que estás visitando**. Vale para todo lo del admin (`/admin*`, `/admin/img`, `/admin/galleries/...`, CSV y TXT, `/api/admin/*`, `/admin-assets/*`). Quien no es admin de ese estudio recibe exactamente la misma respuesta que alguien sin sesión (401, o el 404 pelado en `/admin-assets/`): no se revela qué estudios existen.

- **Estudio original (#1, el tuyo): no perdés acceso al desplegar.** La migración 0028 **no** cargó ningún admin (no conoce `ADMIN_EMAIL`), así que para el estudio #1 los admins son las filas de `tenant_admins` **más** `ADMIN_EMAIL` (camino de arranque). Tu `ADMIN_EMAIL` no te da acceso a ningún otro estudio. Sin `TENANT_BASE_DOMAIN` (modo de un solo estudio) todo queda como antes: solo `ADMIN_EMAIL`, sin leer la tabla.
- **Agregar un admin a un estudio** (desde T7.8 se hace en la pantalla **Estudios**, ver más abajo; este SQL queda como **respaldo**; el email va en minúsculas **ASCII** y sin espacios: la base lo exige y la app compara solo plegando A-Z, así que un email con letras no ASCII se guarda tal cual lo escribe Access, sin pasar a minúsculas). Reemplazá `<id>` por el id del estudio (`SELECT id, subdomain FROM tenants;`):

```bash
npx wrangler d1 execute DB --remote --command "INSERT OR IGNORE INTO tenant_admins (email, tenant_id) VALUES ('persona@ejemplo.com', '<id>');"
```

- **Quitar un admin:** `DELETE FROM tenant_admins WHERE email = 'persona@ejemplo.com' AND tenant_id = '<id>';` (mismo `wrangler d1 execute`). Rige en el **siguiente** pedido; no hay caché entre pedidos.
- **Dos pasos por persona nueva:** (1) su email en la policy de Access de `*.shots.ar` (T7.9) y (2) su fila en `tenant_admins` para su estudio. Sin la fila entra a Access pero el admin le responde 401.
- Si el email llega vacío o raro, nadie es admin. Si la base falla justo al consultar `tenant_admins`, el admin responde **503** (no 401) y no se recuerda como "no admin"; el dueño del estudio #1 (`ADMIN_EMAIL`) sigue entrando porque su camino no consulta la base.

### Google Drive por cuenta (T7.5)

**Un solo proyecto de Google Cloud** (el del paso 1) y **un solo cliente OAuth** sirven a todas las cuentas. Cada persona conecta **su propio** Drive (solo lectura, `drive.readonly`) desde `/admin/setup` de su estudio; la app nunca escribe en Drive.

- **Un solo callback.** Google siempre vuelve a **una** dirección fija, la misma para todos: por defecto la de hoy (`PUBLIC_ORIGIN` + `/admin/google/callback`, o sea `https://gallery.381studios.ar/admin/google/callback`). **No tenés que cambiar nada en Google Cloud**: la *Authorized redirect URI* del paso 1 ya es esa. No agregues una URI por estudio (Google no acepta comodines). Opcional: `OAUTH_CALLBACK_ORIGIN` (un origen `https://...` sin ruta) para usar otro host fijo; si lo ponés, esa URI (`<origen>/admin/google/callback`) tiene que estar autorizada en Google **antes** de desplegar, y ese host necesita una aplicación de Cloudflare Access que cubra `/admin/google/callback` (con el mismo AUD). Si está mal escrita, **conectar falla (400)**, no se usa otra dirección.
- **Cómo vuelve cada persona a su estudio.** Al tocar **Conectar** en `https://<estudio>.shots.ar/admin/setup`, la app firma un `state` con el estudio, un nonce de un solo uso y quién lo inició. Al volver, el callback toma el estudio **solo de ese `state`** (nunca del host), exige que la persona logueada en Access sea admin de **ese** estudio **y** la misma que inició el flujo, guarda los tokens de ese estudio y la manda a `https://<estudio>.shots.ar/admin`.
- **Cifrado.** Los tokens se cifran con una clave derivada (HKDF) de `TOKEN_KEY` y el id del estudio, con el estudio como dato autenticado: una fila copiada a otro estudio no se descifra. **No reconectás Google al desplegar:** los tokens que ya tenía el estudio #1 siguen leyéndose (formato anterior, **solo** para el estudio #1). **El estudio #1 sigue ESCRIBIENDO el formato anterior** mientras la variable `TOKEN_V2_TENANT1` no valga exactamente `1`: la versión previa de la app toma el formato nuevo por corrupto y desconectaría tu Google, así que un *rollback* después de escribirlo te obligaría a reconectar. **Dejala apagada** hasta que el despliegue multi-cuenta sea definitivo (T7.10); recién entonces ponela en `1` (en `wrangler.jsonc`, `vars`): el estudio #1 reescribe sus tokens en el formato nuevo en la próxima renovación (hasta una hora). **Con la variable en `1`, volver a una versión anterior requiere reconectar Google.** Los demás estudios siempre escriben el formato nuevo (no existían antes). Leer funciona siempre con ambos formatos. Si algún token no se puede descifrar (por ejemplo, `TOKEN_KEY` equivocada), la app **no lo borra**: pide reconectar y vuelve a funcionar si restaurás la clave. **Nunca cambies `TOKEN_KEY`** (obligaría a que cada persona reconecte).
- **Lo que cambia para las cinco personas:** (1) van a su `/admin/setup`, tocan **Conectar con Google**, (2) eligen su cuenta de Google y ven el aviso **"Google no verificó esta app"** (Avanzado → continuar), (3) aceptan solo lectura y (4) vuelven a su estudio. Si dejan de ver su Drive (revocaron el acceso, cambiaron la contraseña), vuelven a tocar Conectar. Nadie ve ni usa los tokens de otro estudio.
- **Límites de Google (VERIFICADO en la ayuda de Google Cloud Console, "Manage App Audience").**
  - En estado **Testing** la pantalla de consentimiento admite hasta **100 usuarios de prueba**, y la autorización **y el refresh token** de un usuario de prueba **vencen 7 días después del consentimiento**: en Testing cada persona tendría que reconectar cada semana. **Publicá la app (Publish app → In production)** para evitarlo (el paso 1 ya lo pide).
  - Una app **sin verificar** que pide permisos sensibles o restringidos tiene un tope de **100 usuarios nuevos durante toda la vida del proyecto** y muestra la pantalla de "app no verificada". Para cinco personas alcanza de sobra.
  - `drive.readonly` es un permiso **restringido**; la verificación de permisos restringidos **lleva tiempo**. Los permisos de identidad básicos están exentos.
  - Cualquier otro detalle (costo o requisitos exactos de la verificación, qué pasa al llegar al tope) **no está verificado**: consultalo en la consola antes de depender de él.
- **Access y el callback por defecto.** `gallery.381studios.ar` (el callback por defecto) está detrás de la aplicación de Cloudflare Access del estudio #1: Access corre **antes** que la app, así que su policy tiene que listar **a todos los admins de todos los estudios** (si no, la persona no llega al callback aunque sea admin de su estudio; la app igual verifica en cada pedido que sea admin de ese estudio). Es una **precondición de T7.9**.
- **Cookies de sesión (`SESSION_SECRET`).** Decisión: un solo secreto para todas las cuentas; cada cookie firmada lleva el estudio (`t`) y solo vale en ese estudio. No se deriva una clave por estudio: cambiaría la firma del estudio #1 y cerraría las sesiones de todos sus visitantes.

### Ver el PIN actual en el admin

La migración `0032_pin_copy.sql` agrega una columna `pin_enc` a `galleries` y `clients` (solo `ADD`, no reconstruye tablas; se aplica sola en el Deploy). No hay variables nuevas. El PIN se sigue verificando con el hash; `pin_enc` es una copia cifrada (AES-GCM, clave por estudio derivada de `TOKEN_KEY`) que solo sirve para mostrarlo en el editor del álbum y en la página del cliente. **Los PIN definidos antes de este cambio no se pueden ver:** hay que volver a definirlos. Si `TOKEN_KEY` cambia, el admin deja de mostrarlos (los visitantes entran igual) hasta que los definas de nuevo. Ojo: con esto, quien tenga la base de datos **y** `TOKEN_KEY` puede leer los PIN.

### El cron de un minuto (T7.6)

Desde T7.6 hay **un solo Cron Trigger: `* * * * *` (cada minuto)**. Reemplaza al de `*/15 * * * *` y al de precalentamiento por separado. Cada minuto, en una sola ejecución (plan gratis: 50 consultas a D1 y 50 subrequests por ejecución):

1. Mira a las cuentas con Google conectado, hasta **10 por minuto** en rotación (con más de 10, cada cuenta se mira cada `ceil(cuentas / 10)` minutos; no se guarda ningún cursor, el reloj rota).
2. Por cada una (salvo las que ya se sincronizaron por cambios hace menos de 2 minutos) hace **una** llamada barata a Drive (se corta en la primera página con cambios) ("¿cambió algo desde el último token?"). Si no cambió nada, **no escribe nada en la base**.
3. **Sincroniza una sola cuenta por minuto**: primero las que ya se sabe que les toca (nunca sincronizadas o con la última pasada de hace 14 minutos o más), sin gastar antes chequeos; si no hay, la que más hace que no se sincroniza entre las que tienen cambios. Una carpeta nueva aparece en **uno o dos minutos** (si dos cuentas suben a la vez, la segunda espera un minuto más). Además, cada cuenta se sincroniza completa **cada 14 minutos aunque Drive no avise cambios** (así maduran los archivos "faltantes" y los avisos de conflicto, como con el cron de 15 minutos).
4. **Precalienta una sola cuenta** con fotos pendientes (las "idle" no cuestan nada), con lo que sobre de la ejecución.

Una cuenta con error (Google desconectado o vencido, Drive 403/5xx, sync fallido) queda anotada **solo en su propio** "último error" (texto genérico, sin ids), se deja en paz 5 minutos y **no frena a las demás**. Sin `TENANT_BASE_DOMAIN` (modo de un solo estudio, hoy) solo se atiende al estudio #1, y si algo falla la ejecución del cron figura como fallida, igual que antes.

**Qué ves en Cloudflare después del deploy:** Workers & Pages → tu Worker → **Settings → Triggers → Cron Triggers**: **un solo cron, `* * * * *`** (el de `*/15 * * * *` desaparece solo al desplegar, porque `wrangler.jsonc` lista solo uno; el plan gratis permite 5 por cuenta). En **Observability / Logs** verás una ejecución por minuto; los errores de una cuenta salen como `cron: change check failed`, `cron: sync failed` o `cron: warm failed` (solo el nombre del error, nunca ids ni nombres).

**Escrituras a D1 (plan gratis: 100 000 filas escritas por día para toda la cuenta).** Un minuto sin novedades escribe **0 filas**. Lo que sí escribe una cuenta tranquila: la sincronización completa de seguridad (3 filas: lock, sello `sync_last_ok`, soltar el lock, unas 100 por día) y el marcador de "nada para precalentar" (3 filas cada 5 minutos, 864 por día). **Medido en la ronda adversaria para el estudio #1 tranquilo: 1 544 filas por día** (más que mi estimación inicial de ~1 200; el resto son las filas del marcador y del sello de cada pasada). Con **5 cuentas tranquilas: ~7 700 por día** (≈ 8 % del tope; D1 puede contar además las filas de índice). **Drive muy movido:** el feed de cambios de Drive cubre **todo el Drive** de la cuenta (no solo la carpeta del estudio), así que una cuenta con mucha actividad ajena reporta "cambios" todo el día. Por eso hay un mínimo de **2 minutos entre dos sincronizaciones disparadas por cambios** de la misma cuenta (se recuerda en memoria del isolate, sin escribir: un isolate nuevo puede permitir una más) y, como la plataforma sincroniza **una sola cuenta por minuto**, el techo es **30 sincronizaciones por hora por cuenta** (60 por hora entre todas). Cada sincronización de una biblioteca sin novedades escribe ~3 filas: hasta ~2 200 filas por día por cuenta, **~11 000 por día para 5 cuentas** con Drive siempre movido, que sumadas a las ~7 700 tranquilas dan **~19 000 por día (≈ 19 % del tope)**, sin contar fotos nuevas ni visitas. No se descartan los cambios "ajenos" a la carpeta (habría que mirar los ids de cada página contra la base: una consulta más por chequeo); ese es el costo aceptado.

**Límites por ejecución (plan gratis) y qué pasa al pasarse.** La sincronización recibe como tope de consultas a D1 lo que la ejecución todavía no gastó (50 menos las lecturas de estado y los chequeos). Si no alcanza, **se corta limpia** (queda un estado consistente, la próxima pasada sigue) y **no se anota error ni espera**; solo si ni con el tope casi completo alcanza (una biblioteca demasiado grande para 50 consultas) se anota "Library too large…" y se reintenta a los 5 minutos. **Workers Paid:** poné la variable `D1_QUERIES_PER_INVOCATION` (por ejemplo `"1000"`) para que el tope siga a tu plan; sin ella se asume el plan gratis (50). Cada llamada a Drive o a Google lleva un timeout de 5 s y cada chequeo de cambios 4 s (nunca más que el timeout por llamada, y alcanza para renovar el token y consultar): una cuenta colgada se anota como "Drive check timed out" **solo en su cuenta**, espera 5 minutos y no frena a las demás. **La fase de chequeos entera tiene un tope de 8 s**: pasado ese tiempo no se empiezan más chequeos (las cuentas que no se alcanzaron **no** se anotan como error, la rotación del reloj las pone antes en un minuto posterior) y el último se corta a lo que quede. Tiempo máximo de una pasada: 8 s de chequeos + la sincronización de una cuenta (sus llamadas tienen timeout de 5 s cada una). Con más de 200 cuentas conectadas, la lista se lee por páginas de 200 que rota el reloj (se avisa una línea por minuto con los conteos).

**Si algo sale mal:** para volver al comportamiento anterior, revertí el commit de T7.6 (vuelve el cron de 15 minutos y el de 1 minuto por separado).

### Marca, zona horaria y límite de galerías por cuenta (T7.7)

Todo lo que ve cada cuenta sale de **su** cuenta, nunca del entorno del estudio #1:

- **Nombre del estudio.** El admin de cada cuenta lo edita en Ajustes, Marca (máx. 60 caracteres, sin caracteres de control). Sin ese ajuste se usa el nombre de la fila de `tenants` y, si no sirve, "Galleries". Solo el estudio #1 usa `STUDIO_NAME` del entorno como respaldo. El nombre aparece escapado en títulos, etiquetas OG/Twitter, manifest, tarjeta imprimible y QR.
- **Zona horaria.** Se elige en la misma pantalla de una lista desplegable (por ejemplo "(UTC−03:00) Montevideo — Uruguay"); se guarda el nombre IANA (`America/Montevideo`) y se valida en el servidor. Orden: ajuste de la cuenta, `tenants.timezone`, `America/Argentina/Buenos_Aires`. El estudio #1 usa `TIMEZONE` del entorno antes que `tenants.timezone`. La usan las fechas del admin, los vencimientos y la planilla de actividad (la columna "Fecha" nombra la zona; la de Buenos Aires sigue llamándose "Fecha (AR)"). Cambiarla no mueve ningún dato guardado (todo se guarda en UTC), solo cómo se muestra y cómo se lee una fecha nueva.
- **Origen público (links, QR, tarjeta, OG, manifest).** Un solo ayudante (`canonicalOrigin` en `app/lib/server/public-url.ts`) lo arma con datos de la cuenta, no con el `Host` del pedido: estudio #1 = `PUBLIC_ORIGIN` (hoy `https://pato.shots.ar`; `gallery.381studios.ar` sigue sirviendo el sitio pero ya no es la que se reparte), después `custom_host` de la cuenta, después `<subdominio>.<primer TENANT_BASE_DOMAIN>`. Sin `TENANT_BASE_DOMAIN` ni `PUBLIC_ORIGIN` (desarrollo) se usa el origen del pedido.
- **Límite de galerías.** `tenants.max_galleries` (columna que ya existe desde la migración 0028; `NULL` = sin límite, que es lo que tiene el estudio #1: no hace falta migración). Rige solo con `TENANT_BASE_DOMAIN` puesto. El sync **no crea** las carpetas nuevas que pasarían el límite: las cuenta en una nota (`sync_capped`), sigue actualizando las galerías que ya existen y no falla para nadie. El admin de la cuenta ve "Galerías 3 / 10" en la lista y en Ajustes, y un aviso cuando el límite frenó carpetas; no puede cambiarlo. Bajar el límite no borra nada. Al subirlo (o quitarlo) el siguiente sync rehace el escaneo y crea las carpetas que faltaban, sin esperar cambios en Drive (el cron lo hace en unos 14 minutos como máximo, por el sync de seguridad; "Sincronizar ahora" lo hace al instante).

Cómo fija el dueño el límite de una cuenta: desde T7.8 se hace en **Estudios** (campo "Tope de galerías", ver la sección siguiente); este SQL queda como **respaldo**. Con un respaldo reciente (`wrangler d1 export`):

```sh
# poner el límite en 10 galerías
wrangler d1 execute DB --remote --command "UPDATE tenants SET max_galleries = 10 WHERE subdomain = 'ana'"
# sin límite
wrangler d1 execute DB --remote --command "UPDATE tenants SET max_galleries = NULL WHERE subdomain = 'ana'"
# ver cuántas galerías usa cada cuenta
wrangler d1 execute DB --remote --command "SELECT t.subdomain, t.max_galleries, (SELECT count(*) FROM galleries g WHERE g.tenant_id = t.id) AS galerias FROM tenants t"
```

El valor tiene que ser un entero mayor o igual a 0 (la tabla lo exige).

### La pantalla de Estudios (T7.8): crear, editar y borrar cuentas sin SQL

Solo para **el dueño de la plataforma**: los admins del estudio #1 (sus filas de `tenant_admins` más `ADMIN_EMAIL`), entrando por **la dirección del estudio #1** (`https://gallery.381studios.ar/admin/tenants`, también la del menú **Estudios**). El admin de cualquier otro estudio recibe un 404 (en la pantalla y si manda el formulario a mano) y no ve el link. Sin `TENANT_BASE_DOMAIN` (modo de un solo estudio) la pantalla no existe (404).

- **Crear un estudio.** Nombre (hasta 60 caracteres) y subdominio: **una sola palabra**, letras sin tildes, números y guiones (hasta 32), sin puntos ni el dominio (`acme`, no `acme.shots.ar`). Se pasa a minúsculas; se rechazan las palabras reservadas (`www`, `admin`, `api`, `app`, `mail`, `static`, `img`, `dl`, `assets`, `brand`), los nombres con acentos o en `xn--`, y los que ya usa otro estudio (el del estudio #1 incluido) o que coinciden con el dominio propio de otro. El estudio nace **sin administradores**: agregá uno a continuación.
- **Editar** (un solo botón Guardar, todo o nada): nombre, subdominio, dominio propio y tope de galerías. **Cambiar el subdominio rompe los links que ya se compartieron.** Cada servidor tarda hasta 60 segundos en enterarse del cambio (caché de dirección). **Dominio propio (`custom_host`):** solo el nombre (`fotos.estudio.com`), sin `https://`, puerto, barra ni punto final; si es internacional, en su forma `xn--`; no puede ser una IP, ni estar bajo `TENANT_BASE_DOMAIN`, ni ser uno de `LEGACY_HOSTS`, ni el de otro estudio. La app lo usa para los links, QR y tarjeta del estudio; **el dominio tiene que apuntar a la plataforma** (Worker Route y certificado: T7.9). **El dominio propio del estudio #1 no se cambia desde la pantalla** (es el host de los links que sus clientes ya tienen y el desde el que vos entrás): si hiciera falta, usá el SQL de respaldo. **Tope de galerías:** vacío = sin tope, entero desde 0. **Cuentan todas las galerías, también las archivadas** (decisión del dueño): para hacer lugar hay que eliminar una galería. Bajar el tope no borra nada.
- **Administradores.** Agregás y quitás por email (se pasa a minúsculas ASCII, como en T7.4). No se puede quitar al **último** admin de un estudio distinto del #1 (quedaría sin acceso). El estudio #1 puede quedarse sin filas porque `ADMIN_EMAIL` sigue entrando. **Sigue haciendo falta, además, el email en la policy de Cloudflare Access** (T7.9): esta pantalla no toca Access.
- **Eliminar un estudio.** Hay que escribir su subdominio. Borra **todas** sus filas en todas las tablas (también ajustes, tokens de Google y carpetas ignoradas) y todos los archivos de su carpeta de caché en R2 (`t/<id>/`); **no toca Drive** ni los archivos viejos sin prefijo (esos son del estudio #1). Se hace en **pasos** (el plan gratis permite 50 consultas y llamadas a R2 por pedido): la página manda un paso tras otro sola y muestra cuántos registros y archivos va borrando; si cerrás la pestaña o falla algo, volvé a escribir el subdominio y enviá: sigue donde quedó (lo que falta en la base y en R2 es el progreso, no se guarda nada aparte). **El estudio #1 no se puede eliminar.** Mientras dura, el estudio ya no tiene administradores ni Google conectado; si durante el borrado entra una escritura nueva (una visita), el último paso lo detecta y hace otra vuelta.
- **Respaldo por SQL.** Los comandos de arriba (admins, `max_galleries`, `custom_host`, `subdomain`) siguen sirviendo si la pantalla no está disponible. Si una escritura que ya estaba en vuelo dejó un archivo bajo `t/<id>/` después de borrar el estudio (raro; el último paso lo barre una vez más, pero no hay garantía), queda un prefijo huérfano sin fila en `tenants`: se puede listar a mano con `npx wrangler r2 object list <bucket> --prefix t/` (un paso de borrado sobre ese id lo limpia: el paso de un estudio que ya no existe solo barre el prefijo). Para borrar un estudio **no** hay SQL de respaldo: usá la pantalla (los datos están en 14 tablas y en R2).

## Pasar a shots.ar (T7.9 + T7.10): un solo recorrido, en orden

> **Este recorrido está pensado para hacerlo sin abrir nunca una terminal.** Todo es hacer clic en GitHub, Cloudflare, Google y en tu propio panel. Los cambios de configuración (rutas, variables) **no los editás vos**: le pedís a Claude que prepare un *pull request* y vos solo apretás **Merge** (ver "Cómo se hace un cambio de configuración"). Los comandos de consola quedan al final de cada tema, solo en una nota "Alternativa para quien usa terminal".

Para qué sirve: que tu estudio pase de `gallery.381studios.ar` a `<tu-nombre>.shots.ar` (el tuyo va a ser `pato.shots.ar`), que `gallery.381studios.ar` siga vivo **solo para redirigir** (los links que ya mandaste a tus clientes siguen funcionando), y después crear las cuentas de las otras cuatro personas. **Hacelo en este orden y no saltees pasos.** Cada paso dice qué hacer, cómo comprobar que salió bien y cómo deshacerlo. **No pases al paso siguiente si la comprobación falla.**

### Antes de empezar (una página)

Tildá cada línea. Si algo no es verdad, resolvelo primero.

- [ ] **Cuenta de GitHub** con acceso de escritura al repositorio de la galería (entrás en <https://github.com>). El repositorio tiene que ser **privado** (la copia de seguridad contiene tus datos).
- [ ] **Cuenta de Cloudflare** (<https://dash.cloudflare.com>) donde están `381studios.ar` **y `shots.ar`** como dominios activos (en **Websites** de Cloudflare los dos figuran como **Active**).
- [ ] **Cuenta de Google Cloud** (<https://console.cloud.google.com>), la del proyecto de la galería ("381studios").
- [ ] **El Deploy más reciente en verde** (GitHub → pestaña **Actions** → **Deploy** → el primero de la lista tiene una tilde verde). Eso confirma que la migración `0031` ya está aplicada.
- [ ] **Los cinco emails** de las cinco personas que van a usar la plataforma (el tuyo y los de las otras cuatro), anotados en minúsculas.
- [ ] **Una persona de confianza que te acompañe** (o Claude en el chat) para el momento en que una pantalla no se vea como se describe acá.
- [ ] **Una hora tranquila**, sin clientes mirando galerías. Ningún paso corta tu sitio actual hasta el paso 7.

**Si una pantalla no se parece a lo que dice esta guía, pará y contale a Claude qué ves** (mejor con una captura). Los menús de Cloudflare y de Google cambian de lugar y de nombre seguido, y las pantallas de esta guía **no se pudieron comprobar contra los servicios reales** (ver la lista del final). Un paso que no entendés no se improvisa.

### Palabras

- **Repositorio:** la carpeta de GitHub donde vive el código de tu galería.
- **Pull request (PR):** un pedido de cambio en GitHub; muestra qué líneas cambian antes de aplicarlas.
- **Merge:** aceptar un pull request (botón verde **Merge pull request**): el cambio pasa a `main`.
- **Deploy:** publicar la versión nueva del sitio; ocurre solo después de cada Merge y lo ves en **Actions → Deploy**.
- **Actions:** la pestaña de GitHub donde corren los procesos automáticos (Deploy, Backup, Restore).
- **Workflow:** uno de esos procesos automáticos; los de esta guía se arrancan con un botón **Run workflow**.
- **Artifact:** el archivo que un workflow deja para descargar al final de su página.
- **Bookmark (de Time Travel):** un código largo que marca un instante exacto de tu base de datos; sirve para volver a ese instante.
- **Time Travel:** la función de Cloudflare que guarda el historial de tu base de datos para poder volver atrás.
- **Base de datos (D1):** donde la app guarda galerías, clientes, ajustes y visitas (tus fotos originales no: esas están en tu Drive).
- **DNS / registro DNS:** la agenda de direcciones de internet; un registro dice "este nombre va a este lugar".
- **Registro comodín (`*`):** un registro DNS que vale para cualquier nombre delante de `shots.ar` (`ana.shots.ar`, `pato.shots.ar`, etc.).
- **Worker:** el programa de tu galería, que corre dentro de Cloudflare.
- **Ruta del Worker (Worker route):** la regla que le dice a Cloudflare "los pedidos a esta dirección los atiende mi Worker".
- **Cloudflare Access:** el portero que pide iniciar sesión antes de dejar entrar a `/admin`.
- **Política de Access (Access policy):** la lista de quién puede pasar por ese portero (acá, los emails).
- **Hostname público:** una dirección (como `*.shots.ar`) que le agregás a una aplicación de Access para que también la proteja.
- **URI de redirección (redirect URI):** la dirección a la que Google devuelve a la persona después de aceptar; Google solo acepta las que le cargaste.
- **Estudio (tenant):** una cuenta de la plataforma, con sus galerías, su Google y sus administradores.

### Cómo se hace un cambio de configuración (pasos 3, 7 y 8)

No editás ningún archivo. Cada vez:

1. Le escribís a Claude: *"Preparame el pull request del paso N de la guía de shots.ar"*.
2. Claude te pasa el link del pull request. Ábrilo: arriba dice **Files changed** (Archivos cambiados): ahí ves, línea por línea, qué cambia. Comparalo con la lista "Qué cambia este PR" del paso (es corta).
3. Esperá a que abajo, en **Checks**, todo diga **All checks have passed** (tildes verdes).
4. Tocá el botón verde **Merge pull request** → **Confirm merge**.
5. Andá a **Actions → Deploy**: el primero de la lista (en amarillo mientras trabaja) tiene que terminar con **tilde verde** (tarda unos minutos). Si queda en rojo (cruz), **no sigas**: contale a Claude y revertí (ver "Si algo sale mal").

### Paso 1. Copia de seguridad (no se saltea)

**Mientras corre un Deploy no ejecutes Backup** (un export tomado en medio de una migración puede quedar incompleto; el workflow lo rechaza si falta una tabla principal). Backup y Deploy comparten fila de espera, pero GitHub guarda un solo run pendiente: si dudás, repetí la copia cuando **Actions** no tenga nada en amarillo. Backup se niega a correr si el repositorio no es privado y solo corre desde `main`.

**Qué tenés siempre, aunque te saltees este paso:** D1 Time Travel guarda el historial de tu base automáticamente (siempre está activo; la ventana es de 7 días en Workers Free y de 30 días en Workers Paid). Y **cada Deploy** ya anota un *bookmark* en su paso **"Record database state before migrations"**, justo antes de aplicar las migraciones. Es decir: existe un punto de retorno incluso si no hacés el archivo. Igual hacé este paso: te da un **archivo** guardado fuera de Cloudflare y un bookmark de hoy.

1. Entrá a GitHub, a tu repositorio de la galería.
2. Tocá la pestaña **Actions** (arriba, entre **Pull requests** y **Projects**).
3. En la columna izquierda tocá **Backup database**.
4. A la derecha aparece una barra celeste que dice "This workflow has a workflow_dispatch event trigger". Tocá **Run workflow** (botón gris con una flecha) → en el cuadro que se abre, el botón verde **Run workflow**.
5. Esperá unos segundos y recargá la página (F5): aparece una fila nueva con un círculo amarillo. Cuando el círculo se vuelve **tilde verde** (1 a 3 minutos), tocá el **nombre** de esa fila.
6. Estás en la página del run. Debajo del título hay un recuadro **Summary**. Ahí dice **"Copia de seguridad lista"** y muestra el **bookmark** en un cuadro gris. **Copialo** (seleccionalo con el mouse, Ctrl+C) y pegalo en una nota tuya (un bloc de notas o un mail a vos mismo).
7. Bajá hasta la sección **Artifacts** (al final de la página). Tocá el nombre `backup-AAAA-MM-DD-HHMMSS.sql` para **descargar** el archivo (viene en un .zip: se guarda en tu carpeta Descargas). Movelo a un lugar privado (no a una carpeta compartida).
8. **Borrá el archivo de GitHub:** en esa misma sección, el ícono de tacho a la derecha del nombre. Si no lo hacés, GitHub lo borra solo a los 7 días.

> **Por qué el repositorio debe ser privado:** el archivo contiene tus datos (clientes, emails, visitas, ajustes; los tokens de Google van cifrados pero igual son sensibles). En un repositorio público, cualquiera podría bajarlo. Si tu repositorio es público, **no ejecutes Backup**: usá solo el bookmark del último Deploy (la nota de abajo explica dónde está).

**Si el run sale en rojo (cruz):** abrí el run y tocá el paso en rojo. Si dice "Faltan los secrets CLOUDFLARE_API_TOKEN…", los secrets de GitHub no están cargados (sección 3 de esta guía). Si dice otra cosa, copiale el texto a Claude.

**Si no pudiste hacer el backup (o preferís no tenerlo):** abrí **Actions → Deploy** → el último run en verde → el trabajo **deploy** → el paso **Record database state before migrations**: ahí figura el bookmark (una línea con cuatro bloques de letras y números separados por guiones).

**Comprobá:** tenés un bookmark anotado y (si hiciste el backup) un `.sql` de más de unos pocos KB. **Deshacer:** no hay nada que deshacer; para volver atrás está **Restore database** (ver "Volver la base atrás").

> **Alternativa para quien usa terminal:** `npx wrangler d1 export DB --remote --output backup-antes-de-shots.sql` y `npx wrangler d1 time-travel info DB`.

### Paso 2. Cloudflare y Google: DNS, Access, permisos y redirección (todavía nada cambia para tus clientes)

> **Aviso:** los nombres de menús de esta página son de memoria y **no están comprobados** contra las pantallas actuales. Si lo que ves es distinto, **pará y contale a Claude qué ves** (con captura). Nada de este paso toca tu sitio actual: son altas que se pueden borrar.

**2a. DNS comodín (para que cualquier `algo.shots.ar` llegue a Cloudflare).**

1. Entrá a <https://dash.cloudflare.com> e iniciá sesión.
2. En la pantalla de inicio, en la lista **Websites** (o **Domains**), tocá **`shots.ar`**.
3. En el menú de la izquierda tocá **DNS** y, dentro, **Records**. Ves una tabla (puede estar vacía) con columnas Type, Name, Content, Proxy status.
4. Tocá el botón azul **Add record**. Se abre una fila o un panel con campos.
5. **Type:** elegí `A`. **Name:** escribí `*` (solo un asterisco). **IPv4 address:** escribí `192.0.2.1` (una dirección de relleno: el Worker contesta antes de llegar). **Proxy status:** tiene que mostrar la **nube naranja** (Proxied); si está gris, tocala para que se ponga naranja. Dejá lo demás como está.
6. Tocá **Save**. La tabla ahora muestra una fila `A  *  192.0.2.1  Proxied`.

**Comprobá:** esa fila está en la tabla con la nube naranja. **Deshacer:** en esa fila, **Edit → Delete**.

**2b. Permiso del token de GitHub para la zona `shots.ar`.** El token de API que cargaste en GitHub (sección 3) solo cubre `381studios.ar`; sin esto, el Deploy del paso 3 falla al crear las rutas de `shots.ar`.

1. Cloudflare → ícono de tu perfil (arriba a la derecha) → **My Profile** → **API Tokens**.
2. En el token que creaste para esta galería, tocá **Edit** (o los tres puntos → **Edit**).
3. En **Zone Resources**, que hoy dice `Include → Specific zone → 381studios.ar`, **agregá una segunda fila** (**Add more**): `Include → Specific zone → shots.ar`.
4. Tocá **Continue to summary** → **Save** / **Update Token**. **No** hace falta copiar nada: el token es el mismo y el secret de GitHub no cambia.

**Comprobá:** al volver a abrir el token, en **Zone Resources** aparecen las dos zonas. **Deshacer:** volvé a editar y sacá la fila de `shots.ar`.

**2c. Cloudflare Access: las mismas reglas para `*.shots.ar` y los cinco emails.**

1. Cloudflare → en el menú de la izquierda, abajo, **Zero Trust** (puede pedirte elegir tu cuenta/organización).
2. En el menú de Zero Trust: **Access controls** → **Applications** (en algunas versiones: **Access → Applications**). Ves la lista de aplicaciones; una se llama **`381 Galerías Admin`**.
3. En esa fila tocá **Configure** (o el nombre). Usá **la misma aplicación de siempre** (así el `ACCESS_AUD` no cambia): **no crees una nueva**.
4. Buscá la lista de direcciones de la aplicación (**Public hostnames**, o **Application → Add public hostname** en la versión nueva). Tocá **Add public hostname** y completá **tres veces**, una por cada fila:
   - **Subdomain:** `*` · **Domain:** `shots.ar` · **Path:** `admin`
   - **Subdomain:** `*` · **Domain:** `shots.ar` · **Path:** `api/admin`
   - **Subdomain:** `*` · **Domain:** `shots.ar` · **Path:** `admin.data`

   (Es lo mismo que ya hay para `gallery.381studios.ar`, pero con `*.shots.ar`.) **No borres** las filas de `gallery.381studios.ar`.
5. **Policies (Access policies):** en la misma aplicación, buscá la pestaña o sección **Policies** y editá la política que ya existe (**Edit**). En la regla **Include** → selector **Emails**, tienen que figurar **los cinco emails**. Agregá los que falten (uno por línea o con **Add**). **Todos los administradores de todas las cuentas tienen que estar acá:** esta misma política protege también la vuelta de Google, y sin el email la persona no puede conectar su Drive.
6. Guardá (**Save** / **Save application**).

**Comprobá:** al volver a abrir la aplicación ves seis filas de hostnames (tres de `gallery.381studios.ar` y tres de `*.shots.ar`) y los cinco emails en la política. (Que el portero funcione de verdad recién se prueba en el paso 4.) **Deshacer:** borrá las tres filas `*.shots.ar` y dejá solo tu email en la política.

**2d. Google Cloud: agregar la dirección de vuelta de Google.**

1. Entrá a <https://console.cloud.google.com> con tu cuenta de Google y elegí arriba a la izquierda el proyecto de la galería ("381studios").
2. Menú de la izquierda (☰) → **APIs y servicios** → **Credenciales** (o buscá "Google Auth Platform" → **Clients / Clientes**).
3. En **ID de clientes OAuth 2.0** (o **Clients**), tocá el cliente de tipo **Aplicación web / Web application** (el que cargaste en la sección 1).
4. Buscá **URIs de redireccionamiento autorizados / Authorized redirect URIs** y tocá **Agregar URI / Add URI**.
5. Pegá exactamente: `https://app.shots.ar/admin/google/callback`. **No borres** la que ya está (`https://gallery.381studios.ar/admin/google/callback`).
6. Tocá **Guardar / Save**. (Google puede tardar unos minutos en aplicarlo.)

**Comprobá:** en la lista aparecen las dos direcciones. **Deshacer:** borrá la nueva (ícono de tacho) y guardá.

### Paso 3. Activar el modo multi-cuenta (cambio de configuración: PR)

Seguí **"Cómo se hace un cambio de configuración"**, pidiendo el **PR "multi-cuenta"**.

**Qué cambia este PR (en `wrangler.jsonc`, solo esto):**

- [ ] En `routes`: **se agregan** dos rutas de Worker (las que ya estaban no se tocan): `*.shots.ar/*` y `app.shots.ar/*`, ambas con la zona `shots.ar`.
- [ ] En `vars`: se agrega `TENANT_BASE_DOMAIN` = `shots.ar`.
- [ ] En `vars`: se agrega `OAUTH_CALLBACK_ORIGIN` = `https://app.shots.ar`.
- [ ] **No** aparecen `LEGACY_HOST_REDIRECT` ni `TOKEN_V2_TENANT1` (vienen en los pasos 7 y 8).
- [ ] Ningún otro archivo **de la aplicación** cambia. Además de `wrangler.jsonc`, este PR trae solo archivos que no cambian el sitio: pruebas automáticas (`test/…`, `vitest.config.ts`) y esta guía (`DEPLOY.md`).

**Efecto inmediato:** tu sitio viejo **sigue andando igual**: `gallery.381studios.ar` sigue siendo tu estudio (el sistema lo reconoce por su dominio propio, que ya está guardado en tu estudio). Lo único que cambia: Conectar Google ahora vuelve por `app.shots.ar`, y las páginas del sitio viejo y de tu dirección nueva funcionan las dos (hasta el paso 3b, tu estudio todavía tiene el subdominio provisorio `studio`: `studio.shots.ar`). Aparece el menú **Estudios** en tu panel. Cualquier otro nombre de `shots.ar` (por ejemplo `nadie.shots.ar`) contesta "Not found" (404), igual que `app.shots.ar` salvo la vuelta de Google.

**Comprobá:** (1) **Actions → Deploy** con tilde verde; (2) abrí `https://gallery.381studios.ar/` en el navegador: sale tu portada de siempre; (3) abrí `https://studio.shots.ar/` (el nombre provisorio): sale **la misma** portada. **Deshacer:** si ya hiciste el **Paso 11** (la página de inicio de `shots.ar`), deshacelo **primero**. Después pedile a Claude el PR que **revierte** el del paso 3 (saca esas dos rutas y esas dos variables, y la ruta `shots.ar/*`) y hacé Merge: todo vuelve a ser un solo estudio.

> **Después de revertir, borrá también las rutas a mano:** en Cloudflare → **Workers & Pages** → tu Worker → **Settings** → **Domains & Routes**, borrá `*.shots.ar/*`, `app.shots.ar/*` y `shots.ar/*` (ícono de tacho). **No se comprobó si wrangler las borra solo al desplegar el revert**, y si quedan, el Worker (ya en modo de un solo estudio) respondería con tu estudio en **cualquier** nombre de `shots.ar`.

> **Opcional, más adelante (no hace falta):** como `*.shots.ar` recibe pedidos de cualquier nombre, podés agregar una regla de límite de pedidos (Cloudflare → `shots.ar` → **Security** → **WAF** → **Rate limiting rules**) para esa zona. Es una decisión tuya; la app no la necesita para funcionar.

### Paso 3b. Ponerle a tu estudio el nombre `pato` (desde tu panel, sin PR)

**Hacelo apenas termine el Deploy del paso 3, antes del paso 4 y de cualquier redirección (paso 7).** Tu estudio nació con el subdominio provisorio `studio`; el definitivo es `pato`.

1. Abrí `https://gallery.381studios.ar/admin/tenants` (el **host viejo**: sigue siendo tu estudio, así que no te quedás afuera). Cloudflare Access te pide el email como siempre.
2. En la lista de tarjetas, buscá la que lleva la etiqueta **Tu estudio** (la tuya; si solo hay una, es esa). Bajá hasta la sección **Datos del estudio**.
3. En el campo **Subdominio** reemplazá `studio` por `pato` (una sola palabra, minúsculas, sin `.shots.ar`). Debajo, el texto de ayuda dice *"Cambiarlo rompe los links que ya compartieron: dejan de abrir."*: solo afecta a los links que usen `studio.shots.ar`, y todavía no mandaste ninguno (los de tus clientes usan `gallery.381studios.ar`, que no cambia).
4. Dejá **Dominio propio** como está (el del estudio principal no se cambia desde esa pantalla) y tocá **Guardar**. Sale el aviso *"Cambios guardados."*. Cada servidor tarda **hasta 60 segundos** en enterarse del cambio.
5. Abrí `https://pato.shots.ar/admin`: Access te pide el email y entrás a tu panel de siempre.

**Qué pasa con `studio.shots.ar`:** deja de funcionar (contesta "Not found", 404) en cuanto se enteran los servidores (hasta 60 s): el subdominio pertenece a un solo estudio y ahora es `pato`.

**Por qué no te podés quedar afuera:** tu acceso al panel se decide por el **estudio** (su identificador interno), no por el nombre de la dirección, y por tu email (`ADMIN_EMAIL` más la lista de administradores); Access ya cubre `*.shots.ar` (paso 2c), así que `pato.shots.ar/admin` pasa por el mismo portero. Las cookies son por dirección: `gallery.381studios.ar` no se toca. Si `pato.shots.ar` no abriera, seguís entrando por `gallery.381studios.ar/admin/tenants` y corregís el subdominio.

**Comprobá:** `https://pato.shots.ar/admin` muestra tu panel y `https://pato.shots.ar/` tu portada. **Deshacer:** la misma pantalla, el mismo campo, otra vez el valor anterior.

### Paso 4. Comprobar `pato.shots.ar` y volver a conectar Google

1. Abrí `https://pato.shots.ar/admin`. Tiene que aparecer **la pantalla de inicio de sesión de Cloudflare Access** (pide tu email y te manda un código, o te deja pasar con Google, según cómo lo configuraste). Entrá con tu email. Ves tu panel y tus galerías de siempre.
2. Abrí una galería pública y una foto: `https://pato.shots.ar/<tu-galería>`.
3. Entrá a **Ajustes** (menú del panel; dirección `https://pato.shots.ar/admin/setup`). En la sección de Google, tocá **Reconectar**. Se abre Google: elegí tu cuenta, aceptá el permiso de **solo lectura** y volvés a **`https://pato.shots.ar/admin`** con un aviso de "conectado": tu estudio vuelve a su dirección pública guardada (`PUBLIC_ORIGIN`, que desde el paso 6b es `https://pato.shots.ar`). (Si todavía no desplegaste el cambio del paso 6b, volvés a `https://gallery.381studios.ar/admin`, la dirección vieja: es lo esperado; seguí en `pato.shots.ar/admin`.)
   **Vas a ver una vez más la pantalla de inicio de sesión de Cloudflare Access, ahora en `app.shots.ar`** (la sesión de Access es por dirección y la vuelta de Google entra por `app.shots.ar`): entrá con el mismo email. El intento de conexión vale 10 minutos; si tardás más, repetí **Reconectar**.
4. En **Ajustes** tiene que decir **Conectado**; la última sincronización se actualiza en uno o dos minutos.

**Si falla:** pantalla de error de Google "redirect_uri_mismatch" o "400" = la dirección del paso 2d está mal escrita o Google todavía no la aplicó (esperá 5 minutos y probá); "401" = tu email no está en la política de Access (2c). **No sigas** hasta que ande. **Deshacer:** el paso 3.

### Paso 5. Agregarte como administrador de tu estudio (desde la pantalla, sin SQL)

**Por qué ahora y no antes:** la pantalla **Estudios** solo existe con el modo multi-cuenta (paso 3). **Y no es obligatorio para entrar:** hoy ya entrás porque tu email es `ADMIN_EMAIL` (un valor guardado en el sistema), y eso sigue valiendo siempre en tu estudio. Agregarte también a la lista es una segunda puerta para no depender de un solo camino.

1. En el menú de tu panel, tocá **Estudios** (o abrí `https://pato.shots.ar/admin/tenants`). **Solo vos la ves**, entrando por la dirección de tu estudio (`pato.shots.ar` o `gallery.381studios.ar`).
2. Vas a ver una lista de tarjetas, una por estudio; por ahora hay una sola: la tuya, marcada con la etiqueta **TU ESTUDIO**. La tarjeta muestra arriba: *Dirección*, *Galerías: N (sin tope)*, *Google conectado: sí* y *Administradores: N* (probablemente 0).
3. Bajando dentro de la tarjeta, la sección **Administradores** dice: *"El mail configurado como dueño (ADMIN_EMAIL) siempre entra al estudio principal."* y *"Además de acá, la persona tiene que estar en la política de Cloudflare Access."* Después hay un campo **Email** y un botón **Agregar**.
4. Escribí tu email en minúsculas y tocá **Agregar**. Aparece el aviso *"Administrador agregado."* y el contador de administradores sube a 1; tu email queda listado con un botón **Quitar**.

(Esa pantalla edita de verdad a los administradores del estudio #1: su código lo permite y el estudio #1 puede quedar sin filas porque `ADMIN_EMAIL` sigue entrando.) **Comprobá:** recargá la página: tu email sigue en la lista. **Deshacer:** el botón **Quitar** junto a tu email (seguís entrando por `ADMIN_EMAIL`).

### Paso 6. Imágenes guardadas: copiar y después borrar las viejas (T7.3, desde botones de la app)

Esto se hace **dentro de tu panel**, sin consola. Abrí **Ajustes** (`https://pato.shots.ar/admin/setup`) y bajá hasta la sección **"Mantenimiento: archivos de la versión anterior"** (solo la ves en tu estudio).

1. **Botón "Paso 1: copiar archivos".** Tocalo. La página sigue sola de a tandas y va mostrando "Revisados N archivos. Copiados N, ya estaban N, con error N". No borra nada. Cuando termina muestra: *"Listo: copiados N… Pendientes (con error): N. Requieren atención: N."* Qué significa cada número:
   - **Copiados:** archivos que se pasaron ahora al lugar nuevo.
   - **Ya estaban:** ya tenían copia (nunca se pisa).
   - **Con error / Pendientes:** fallaron por un error pasajero. **Tocá "Paso 1" otra vez** hasta que diga **0**; repetir es seguro.
   - **Requieren atención:** un logo cuya copia nueva no tiene la versión correcta: se deja como está y el archivo viejo se conserva; volvé a subir el logo desde Ajustes.
2. **Revisá el sitio:** abrí una galería, una portada y el logo (en el admin y en la página pública): todo debe verse igual.
3. **Botón "Paso 2: borrar los archivos viejos ya copiados".** Solo cuando "Pendientes (con error)" y "Requieren atención" estén en **0**. Marcá la casilla *"Revisé el sitio y entiendo que se borran para siempre…"* y tocá el botón. También sigue sola. El resultado dice *"Listo: se borraron N archivos viejos. Sin copia todavía: N. Copia distinta: N. Copia que no se pudo comparar: N. Con error: N."* Qué significa:
   - **Borrados:** archivos viejos que ya tenían copia idéntica (mismo tamaño, contenido y tipo).
   - **Sin copia todavía:** les falta el Paso 1; hacelo y repetí.
   - **Copia distinta / No comparables / Con error:** esos archivos viejos **se conservan** (no se borran); el sitio sigue andando con ellos. **Confiá en el Paso 2 solo si los tres están en 0.**

**Deshacer:** copiar no destruye nada; **borrar lo viejo no se deshace**, pero solo borra lo que ya tiene copia idéntica, y la app puede volver a generar lo que falte desde Drive. (Más detalle en la sección 8.)

### Paso 6b. Dirección pública: links, QR y tarjeta con `pato.shots.ar` (cambio de configuración: PR, **ya hecho por el PR "dirección pública"**)

**Qué problema resuelve:** después del paso 3b la app seguía repartiendo `https://gallery.381studios.ar/...` en el botón de copiar/compartir, el QR, la tarjeta imprimible, las vistas previas de WhatsApp (OG) y la vuelta de Google. Ahora reparte **`https://pato.shots.ar/...`**.

**Qué cambia el PR:**

- [ ] En `wrangler.jsonc`, `vars`: `PUBLIC_ORIGIN` pasa de `https://gallery.381studios.ar` a `https://pato.shots.ar`. Nada más en la configuración (la ruta `gallery.381studios.ar` **se queda**).
- [ ] El código no cambia de comportamiento (la dirección pública de cada estudio ya salía de un solo ayudante, `canonicalOrigin`; solo cambia el valor). Los otros estudios no cambian: usan su `custom_host` o su `<subdominio>.shots.ar`.

**Qué NO cambia (lo viejo sigue andando):**

- `https://gallery.381studios.ar/<lo-que-sea>` sigue abriendo tu estudio con sus galerías (el sistema lo reconoce por el dominio propio guardado en tu estudio, no por `PUBLIC_ORIGIN`). Los links y QR que ya mandaste (o imprimiste) siguen funcionando, igual que los links de descarga con firma que no vencieron y las cookies/PIN ya puestos en ese host.
- `session.381studios.ar/<slug>` ahora redirige (301) en **un** salto a `pato.shots.ar/<slug>` (antes iba a `gallery.381studios.ar`).
- Conectar Google sigue usando `https://app.shots.ar/admin/google/callback` (`OAUTH_CALLBACK_ORIGIN`, paso 3; **no lo saques**: sin él el callback se movería con `PUBLIC_ORIGIN`) y ahora te devuelve a `https://pato.shots.ar/admin`.
- No se activa la redirección del host viejo (`LEGACY_HOST_REDIRECT`): eso es el paso 7.

**Antes (condición):** abrí `https://pato.shots.ar/admin`: tiene que abrir tu panel (es el paso 3b: el subdominio de tu estudio ya es `pato`). **Si no abre**, no pasa nada grave: mientras el subdominio de tu estudio no sea el de `PUBLIC_ORIGIN`, la app sigue repartiendo la dirección vieja (`gallery.381studios.ar`) o la de tu subdominio actual, nunca una dirección que no abre. Hacé el paso 3b y los links pasan a `pato.shots.ar` solos (hasta 60 s). Lo mismo si más adelante cambiás el subdominio de tu estudio: los links lo siguen. Y el subdominio `pato` queda reservado: ningún otro estudio puede usarlo. Antes también mirá la pantalla **Estudios**: ningún estudio que no sea "Tu estudio" puede tener el subdominio `pato` (el código lo impide al crear o renombrar, pero revisá por si ya existía): si hay uno, **renombralo primero** y recién después hacé el Merge, porque `session.381studios.ar` redirige a `PUBLIC_ORIGIN` sin consultar la base y mandaría esos links viejos a ese otro estudio. Una excepción: `session.381studios.ar` redirige siempre a `PUBLIC_ORIGIN` (no consulta la base), así que con `pato` sin abrir esos links viejos no abrirían: por eso la condición va primero.

**Si más adelante el estudio #1 cambia a otro subdominio y `LEGACY_HOST_REDIRECT=1` (paso 7) está activo:** los links de la app siguen saliendo con la dirección vieja (`gallery.381studios.ar`, porque `PUBLIC_ORIGIN` ya no es la del estudio) y esa dirección responde 308 hacia el subdominio nuevo: anda, pero con un salto de más. Se arregla con un PR que actualice `PUBLIC_ORIGIN` al subdominio nuevo (no hace falta tocar código).

**Qué tenés que hacer:** nada en Google ni en Cloudflare (`*.shots.ar` ya está en la ruta, en Access y en el certificado). Solo mergear el PR y esperar **Actions → Deploy** en verde.

**Comprobá:** (1) abrí `https://pato.shots.ar/admin`, una galería, pestaña **Compartir**: el link y el QR dicen `pato.shots.ar` (probá entrando también por `gallery.381studios.ar/admin`: tiene que decir lo mismo); (2) **Imprimir tarjeta**: el QR escanea a `https://pato.shots.ar/<galería>`; (3) en una ventana privada, un link **viejo** `https://gallery.381studios.ar/<galería>` abre la galería; (4) `https://session.381studios.ar/<galería>` llega a `pato.shots.ar/<galería>`. Lo que ya compartiste antes por WhatsApp puede seguir mostrando la vista previa vieja (WhatsApp la guarda en caché): es normal.

**Deshacer:** un PR que devuelve `PUBLIC_ORIGIN` a `https://gallery.381studios.ar` y Merge. Los links ya repartidos con `pato.shots.ar` siguen abriendo (ese host es de tu estudio).

### Paso 7. Dejar el host viejo solo para redirigir (T7.10; cambio de configuración: PR)

**Antes:** probá un link viejo real (de un mail a un cliente) con el host viejo todavía normal: tiene que abrir. Después seguí **"Cómo se hace un cambio de configuración"**, pidiendo el **PR "redirección"**.

**Qué cambia este PR (en `wrangler.jsonc`):**

- [ ] En `vars`: se agrega `LEGACY_HOST_REDIRECT` = `1` (exactamente `1`).
- [ ] Nada más cambia.

**Qué hace:** cualquier link de `gallery.381studios.ar/lo-que-sea` te lleva (redirección permanente, 308) a `pato.shots.ar/lo-que-sea`. Los links que ya mandaste a tus clientes siguen funcionando. La dirección de destino sale de tu estudio guardado en la base, nunca de lo que mande el navegador. Solo se redirige el host viejo de **tu** estudio. Un formulario enviado al host viejo (que no sea una visita normal) recibe "421 Misdirected Request": se pierde ese envío y hay que recargar la página. El callback de Google en el host viejo no se redirige mientras sea el callback fijo (con `OAUTH_CALLBACK_ORIGIN` puesto en el paso 3 ya no lo es; entonces también se redirige).

**Qué no se redirige:** `/manifest.webmanifest` se sigue sirviendo en el host viejo (un redireccionamiento a otro origen rompe la instalación de la app en el teléfono). Los **archivos estáticos** (`/assets/*`, `/favicon.svg`, `/icons/*`) los contesta Cloudflare antes del Worker, así que tampoco se redirigen; `/favicon.ico` y `/apple-touch-icon.png` sí pasan por el Worker (para que `shots.ar` muestre su propio ícono), pero tampoco se redirigen, y `/robots.txt` lo contesta el Worker sin redirigir (nada de esto afecta a los links de galerías).

**Lo que NO se mantiene al cambiar de host:** las cookies son por host. Un cliente que ya había puesto su PIN en `gallery.381studios.ar` **tiene que ponerlo otra vez** en `pato.shots.ar`; los "favoritos" guardados en su navegador y tu sesión del admin tampoco pasan (volvés a entrar por Access). Las descargas y links con firma siguen valiendo si no vencieron.

**Comprobá:** (1) **Actions → Deploy** en verde; (2) abrí una **ventana privada** del navegador y pegá un link viejo real: la barra de direcciones termina en `pato.shots.ar/...` y abre la galería. **Deshacer:** pedile a Claude el PR que quita `LEGACY_HOST_REDIRECT` (o lo pone en `0`) y hacé Merge. Los navegadores no recuerdan la redirección (se manda sin caché): el efecto desaparece en el siguiente pedido.

> **Alternativa para quien usa terminal:** `curl -I "https://gallery.381studios.ar/algo?x=1"` muestra `HTTP/2 308` y `location: https://pato.shots.ar/algo?x=1`.

**Antes de este paso:** el paso 6b (dirección pública) ya tiene que estar desplegado: así los links nuevos ya salen con `pato.shots.ar` y `session.381studios.ar` redirige en un solo salto.

### Paso 8. Formato nuevo de los tokens de Google de tu estudio (cambio de configuración: PR, solo cuando ya no haya vuelta atrás)

Pedí este PR **solamente** cuando el paso 7 lleve **días** funcionando y no pienses volver a una versión anterior del sitio. **Volver a una versión anterior después de esto obliga a reconectar Google** (la versión previa toma el formato nuevo por dañado y te desconecta). Seguí **"Cómo se hace un cambio de configuración"**, pidiendo el **PR "token v2"**.

**Qué cambia este PR (en `wrangler.jsonc`):**

- [ ] En `vars`: se agrega `TOKEN_V2_TENANT1` = `1` (exactamente `1`).
- [ ] Nada más cambia.

**Comprobá:** en la hora siguiente tu sitio sigue sincronizando (en **Ajustes**, la última sincronización se actualiza sola). **Deshacer:** un PR que pone la variable en `0` o la quita (los tokens ya escritos se siguen leyendo); si ya habías vuelto a una versión vieja, en **Ajustes** tocá **Reconectar**.

### Paso 9. Crear las otras cuatro cuentas

Con tu estudio ya estable en `pato.shots.ar`, entrá a **Estudios** (`https://pato.shots.ar/admin/tenants`; solo vos la ves):

1. En el bloque **Nuevo estudio**: **Nombre** y **Subdominio** (una sola palabra, sin tildes ni puntos; por ejemplo `ana`; quedará `ana.shots.ar`) → **Crear estudio**. Aparece el aviso *"Estudio «…» creado. Agregá un administrador para que pueda entrar."*
2. En la tarjeta del estudio nuevo, sección **Administradores**: escribí el email de esa persona (minúsculas) → **Agregar**. Sin este paso la persona pasa Access pero el admin le contesta 401. Si querés ponerle un límite, en **Datos del estudio** completá **Tope de galerías** y tocá **Guardar**.
3. Confirmá que ese email **ya está** en la política de Access (paso 2c). Si no, agregalo ahí **antes** de avisarle.
4. Avisale a la persona: que entre a `https://<su-subdominio>.shots.ar/admin/setup`, toque **Conectar** y elija **su** cuenta de Google (le va a aparecer "Google no verificó esta app": **Avanzado → continuar**).

**Comprobá:** cada persona ve su panel vacío y **no** ve nada de las otras; el tuyo no cambia. **Deshacer:** en **Estudios**, en la tarjeta de ese estudio, **Eliminar estudio** (hay que escribir su subdominio; borra sus datos y su caché, **no** su Drive).

### Paso 10. Revisar el límite de CPU del plan gratis (el cron de cada minuto)

El plan Workers Free da **10 ms de CPU por ejecución**. El cron de cada minuto mira hasta 10 cuentas por minuto, y no se midió en la plataforma real. **Una vez con las cinco cuentas conectadas:** Cloudflare → **Workers & Pages** → tu Worker → **Metrics** → mirá **CPU time**; y en **Observability → Logs** buscá errores de la ejecución programada ("Exceeded CPU Limit"). Si los ves de forma repetida: (1) probá con menos cuentas conectadas a la vez, o (2) pasá a **Workers Paid** (USD 5/mes) y pedile a Claude el PR que agrega la variable `D1_QUERIES_PER_INVOCATION` (ver "El cron de un minuto"). **Deshacer:** nada; es solo una revisión.

### Paso 11. La página de inicio en `shots.ar` (T7.12)

**Qué es:** `https://shots.ar` (sin nada adelante) muestra una página mínima: qué es, los estudios que **eligieron** aparecer (nombre, logo y enlace a `su-nombre.shots.ar`), una línea para clientes y el enlace a privacidad (`https://shots.ar/privacy`, con el texto de la plataforma). Todo lo demás en `shots.ar` responde "Not found" (no hay panel, ni fotos, ni descargas ahí). La ruta `shots.ar/*` ya viene en `wrangler.jsonc` y se crea sola con el Deploy; lo de abajo es lo que **solo se puede hacer a mano** en Cloudflare. Sin terminal.

**Orden:** primero mergeá el PR y esperá **Actions → Deploy** en verde; después 11a, 11b y 11c.

**11a. Registro DNS del dominio pelado.**

1. Entrá a <https://dash.cloudflare.com> → **Websites** (o **Domains**) → **`shots.ar`**.
2. Menú izquierdo: **DNS** → **Records**.
3. Buscá una fila de tipo **A**, **AAAA** o **CNAME** cuyo **Name** sea **`shots.ar`** (o **`@`**). La fila `*` es el comodín: no cuenta.
   - **Si existe con nube naranja (Proxied):** no toques nada.
   - **Si existe con nube gris (DNS only):** **Edit** → **Proxy status** a **Proxied** → **Save**. (Si esa fila apunta a otro sitio que todavía usás, pará y contale a Claude.)
   - **Si no existe:** **Add record** → **Type** `AAAA` · **Name** `@` · **IPv6 address** `100::` · **Proxy status** **Proxied** → **Save**. Es una dirección de relleno: contesta el Worker.
4. **No toques** las filas `MX` ni `TXT` (correo y verificaciones).

**11b. Apagar las reglas de redirección del dominio pelado.** Si quedan prendidas, `shots.ar` sigue redirigiendo y nunca llega a la app.

1. En el mismo dominio `shots.ar`, menú izquierdo: **Rules** → **Overview** (o **Redirect Rules**).
2. Por cada regla de redirección cuya condición alcance a **`shots.ar`** sin subdominio (por ejemplo `Hostname equals shots.ar`, o "All incoming requests"): apagá su interruptor (**Enabled** → apagado). **Apagala, no la borres.** Son las dos reglas viejas.
   - **Excepción: una regla que alcance a `shots.ar` y también a `www.shots.ar`** (por ejemplo, con las dos condiciones unidas por **Or**, o "All incoming requests"): **no la apagues**, achicala para que quede solo `www`. **Edit** → condición `Hostname equals www.shots.ar` → destino `https://shots.ar` → **Save**, y dejala prendida. Anotá antes cómo estaba (una captura), por si hay que volver atrás.
3. Mirá también **Rules** → **Page Rules**: apagá las que empiecen con `shots.ar/`.
4. Las reglas del **otro** dominio, `shoots.ar` (que manda a `shots.ar`), **quedan como están**.

**11c. Cloudflare Access no tiene que pedir login en la página de inicio.**

1. **Zero Trust** → **Access controls** → **Applications**.
2. Abrí cada aplicación y mirá sus direcciones (**Public hostnames**). Ninguna tiene que ser **`shots.ar`** con el **Subdomain vacío** (las de `*.shots.ar` con path `admin`, `api/admin` y `admin.data` están bien y no se tocan). Si hay una para `shots.ar` pelado, pará y contale a Claude.

**Comprobá** (en una ventana privada): (1) `https://shots.ar` muestra la página **sin** pedir email; (2) `https://shots.ar/privacy` muestra el texto de la plataforma; (3) `https://shots.ar/admin` dice "Not found" o te muestra el login de Access, **nunca** un panel; (4) `https://pato.shots.ar` sigue igual; (5) si tenías una redirección para `www`, `https://www.shots.ar` termina en `https://shots.ar`.

**Aparecer en la página:** cada estudio lo decide en su panel: **Ajustes** (`https://pato.shots.ar/admin/setup`) → **Página de inicio** → **Mostrar mi estudio en shots.ar** → **Guardar**. Viene **apagado**. El logo que se ve es el de fondo claro; sin logo, solo el nombre.

**Buscadores:** `https://shots.ar` y `https://shots.ar/privacy` **sí** se pueden indexar (Google puede mostrar ahí los nombres y logos de los estudios que eligieron aparecer). Se lo permiten solo a Google (`Googlebot`, `Googlebot-Image`) y Bing (`Bingbot`); el resto de los robots sigue con `Disallow: /`. Las páginas de inicio de cada estudio (`https://<estudio>.shots.ar/`) se dejan leer solo para que el buscador vea que dicen `noindex` (no listar): así no aparecen aunque `shots.ar` las enlace. Todo lo demás de los estudios, `app.shots.ar` y `gallery.381studios.ar` sigue cerrado. En `shots.ar`, una dirección con `?...` queda fuera del permiso. Google no lo promete ni es inmediato: puede tardar días o semanas.

- **Avisá a los estudios que ya estaban en la página:** cuando la marcaron, el texto no hablaba de Google. Si alguno no quiere, que desmarque la casilla en **Ajustes**.
- **Comprobá** (sin terminal): abrí `https://shots.ar/robots.txt` (permite `/`, `/privacy` y lo necesario para mostrarlas) y `https://pato.shots.ar/robots.txt` (permite solo `/$`). Si Cloudflare tiene activado **robots.txt administrado** (en la zona `shots.ar`, sección de bots o **AI Crawl Control**), puede agregar líneas propias: miralo ahí mismo.
- **Opcional:** en [Google Search Console](https://search.google.com/search-console) agregá la propiedad `shots.ar` y con **Inspección de URLs** pedí la indexación de `https://shots.ar/`.

**Deshacer:** prendé de nuevo las reglas de 11b (y devolvé a como estaba la que hayas achicado a `www`) y pedile a Claude el PR que quita la ruta `shots.ar/*`; después borrala a mano en **Workers & Pages** → tu Worker → **Settings** → **Domains & Routes** (no está comprobado que wrangler la saque solo).

### Volver la base atrás (Restore database)

Solo si algo salió mal con los **datos** (por ejemplo una migración rota). **Advertencia: la base vuelve exactamente a como estaba en el bookmark y se pierde TODO lo guardado después** (galerías nuevas, clientes, visitas, ajustes). Los archivos de Drive no se tocan.

1. Tené a mano el bookmark (el del paso 1, el del último Deploy en verde, o el de un Backup).
2. GitHub → repositorio → **Actions** → columna izquierda **Restore database** → **Run workflow**.
3. Se abre un cuadro con dos campos: **bookmark** (pegá el código entero, sin comillas ni espacios) y **confirm** (escribí exactamente `RESTAURAR`, en mayúsculas). Tocá el botón verde **Run workflow**.
4. Esperá al tilde verde, abrí la fila y mirá el **Summary**: dice **"Base restaurada"**, con el bookmark al que volvió y **el bookmark anterior**, que es el estado justo antes de restaurar. **Copialo y guardalo:** si te arrepentís, volvés a ejecutar **Restore database** con ese bookmark.
5. Si queda en rojo: "No se restauró nada…" significa que `confirm` no era exactamente `RESTAURAR` o que el bookmark está mal copiado; no se tocó nada. Corregilo y ejecutá de nuevo.

6. **No hagas Merge de nada mientras corre Restore.** Restore comparte fila de espera con Deploy, y GitHub guarda **un solo** run pendiente por fila: si Restore está esperando y un Merge dispara un Deploy, el Deploy puede **reemplazarlo** y la restauración no ocurre. Al terminar, abrí **Actions** y comprobá que la fila de **Restore database** tiene tilde verde y que el Summary dice "Base restaurada"; si no la ves, no se hizo.

**Después de restaurar (importante).** Si volviste a un bookmark **anterior a una migración**, la base quedó con el esquema viejo (y la lista de migraciones aplicadas también), pero el sitio publicado es el nuevo y puede fallar contra ella. Hacé esto, en orden: (1) **no uses el sitio** todavía; (2) pedile a Claude el PR que **revierte el último cambio** y esperá a que **Actions → Deploy** termine con tilde verde (Deploy vuelve a aplicar las migraciones que falten); (3) recién ahí abrí el sitio y comprobá una galería. **Restore solo toca la base de datos:** no toca las imágenes guardadas (R2) ni tu Drive, y no deshace cambios de configuración.

> **Alternativa para quien usa terminal:** `npx wrangler d1 time-travel restore DB --bookmark=<bookmark>`.

### Si algo sale mal en cualquier momento (resumen de reversas)

| Si fallás en… | Volvé así (todo con clics) |
| --- | --- |
| Paso 2 (Cloudflare/Google) | Cada alta se borra donde la creaste (registro DNS, hostnames de Access, fila del token, URI de Google). Tu sitio actual no cambió. |
| Paso 3 | Si hiciste el paso 11, deshacelo primero. Pedí a Claude el PR que revierte el paso 3 y hacé Merge; esperá **Actions → Deploy** en verde. Después borrá a mano las rutas `*.shots.ar/*`, `app.shots.ar/*` y `shots.ar/*` (Workers & Pages → tu Worker → Settings → Domains & Routes): no está comprobado que wrangler las saque. Vuelve el modo de un solo estudio. |
| Paso 3b | En **Estudios**, el mismo campo **Subdominio** con el valor anterior (`studio`) y **Guardar** (entrás por `gallery.381studios.ar/admin/tenants`). |
| Paso 5 | **Estudios** → **Quitar** junto a tu email (seguís entrando por `ADMIN_EMAIL`). |
| Paso 6 | Copiar es seguro de repetir. Borrar lo viejo no se deshace; las imágenes se regeneran desde Drive. |
| Paso 6b | PR que devuelve `PUBLIC_ORIGIN` a `https://gallery.381studios.ar`; Merge. Los links ya repartidos con `pato.shots.ar` siguen abriendo. |
| Paso 7 | PR que quita `LEGACY_HOST_REDIRECT`; Merge. El host viejo vuelve a servir el sitio entero. |
| Paso 8 | PR que pone `TOKEN_V2_TENANT1` en `0`; si habías vuelto a una versión vieja, **Ajustes → Reconectar**. |
| Los datos | **Actions → Restore database** con el bookmark del paso 1 y `RESTAURAR` (pierde todo lo guardado después). |

### Qué **no** está verificado (se descubre recién con la plataforma real)

- **Los dos workflows nuevos (`Backup database` y `Restore database`) no se corrieron contra GitHub ni Cloudflare:** solo hay tests de su texto. En particular: que `wrangler d1 export` funcione desde el runner de GitHub con ese token; el formato del texto de `time-travel info` (el bookmark se busca con un patrón de cuatro bloques hexadecimales; si no lo encuentra, el resumen te manda a leerlo en el registro del paso); que `time-travel restore` no se quede esperando una confirmación en un runner sin teclado; y que la restauración conserve el bookmark anterior que imprime wrangler.
- **Todos los nombres de menús y botones de Cloudflare, Google y GitHub** de esta guía (están escritos de memoria; cambian seguido). Los de **tu propio panel** (Estudios, Administradores, Agregar, Reconectar, los botones del paso 6) salen del código de la app.
- Que el token de API acepte la segunda zona (2b) y que `wrangler deploy` cree las rutas comodín `*.shots.ar/*` sin tocar las que ya existen.
- Que Cloudflare Access acepte el hostname comodín `*.shots.ar` con esos paths en la **misma** aplicación y que las cinco personas entren (los tests usan un Access simulado).
- Que el certificado universal cubra `*.shots.ar` en tu zona y cuánto tardan en propagar.
- El flujo de Google de punta a punta con la URI nueva y con cuentas distintas (los tests simulan a Google).
- Que un navegador real siga el 308 de un link viejo (el código y los tests comprueban la respuesta, no un navegador).
- El límite de CPU del cron en el plan gratis (paso 10) y el costo real en filas escritas de D1 con cinco cuentas.
- Que un cliente con el PIN ya puesto en el host viejo lo tenga que escribir otra vez (esperado por las cookies; no se probó con un navegador).
- La retención de Time Travel (7 días en Free, 30 en Paid) está escrita de la documentación de Cloudflare, no medida en tu cuenta.

## Apéndice: desde tu PC (opcional)

Solo si preferís no usar GitHub Actions. Requiere Node 22, pnpm y git.

```sh
git clone <URL-del-repositorio> 381s-galleries
cd 381s-galleries
pnpm install
npx wrangler login
npx wrangler d1 create 381s-galleries      # copiá el database_id en wrangler.jsonc
npx wrangler r2 bucket create 381s-galleries-cache
pnpm run deploy                            # con "run": `pnpm deploy` es un comando propio de pnpm
# Después del primer deploy, cargá cada secret (SESSION_SECRET, DOWNLOAD_SECRET, TOKEN_KEY,
# GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ADMIN_EMAIL, ACCESS_TEAM_DOMAIN, ACCESS_AUD):
npx wrangler secret put SESSION_SECRET
pnpm secrets:check                         # verifica los 8 secrets y que no exista ALLOW_DEV_ADMIN
```

Los tres secretos aleatorios se generan con `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` (uno distinto para cada uno). Para ver logs en vivo: `npx wrangler tail`.
