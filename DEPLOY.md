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
- Exportar a un archivo:

```sh
npx wrangler d1 export DB --remote --output backup.sql
```

Guardá `backup.sql` fuera del repositorio.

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

Con `TENANT_BASE_DOMAIN` puesto, estar logueado en Access **no alcanza**: el email que Access verifica tiene que ser admin **del estudio del dominio que estás visitando**. Vale para todo lo del admin (`/admin*`, `/admin/img`, `/admin/g/...`, CSV y TXT, `/api/admin/*`, `/admin-assets/*`). Quien no es admin de ese estudio recibe exactamente la misma respuesta que alguien sin sesión (401, o el 404 pelado en `/admin-assets/`): no se revela qué estudios existen.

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
- **Zona horaria.** Se edita en la misma pantalla (nombre IANA, por ejemplo `America/Montevideo`; se valida y se guarda con su grafía canónica). Orden: ajuste de la cuenta, `tenants.timezone`, `America/Argentina/Buenos_Aires`. El estudio #1 usa `TIMEZONE` del entorno antes que `tenants.timezone`. La usan las fechas del admin, los vencimientos y la planilla de actividad (la columna "Fecha" nombra la zona; la de Buenos Aires sigue llamándose "Fecha (AR)"). Cambiarla no mueve ningún dato guardado (todo se guarda en UTC), solo cómo se muestra y cómo se lee una fecha nueva.
- **Origen público (links, QR, tarjeta, OG, manifest).** Un solo ayudante (`canonicalOrigin` en `app/lib/server/public-url.ts`) lo arma con datos de la cuenta, no con el `Host` del pedido: estudio #1 = `PUBLIC_ORIGIN` (`gallery.381studios.ar` sigue siendo su dirección canónica mientras vivan los links viejos), después `custom_host` de la cuenta, después `<subdominio>.<primer TENANT_BASE_DOMAIN>`. Sin `TENANT_BASE_DOMAIN` ni `PUBLIC_ORIGIN` (desarrollo) se usa el origen del pedido.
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

Para qué sirve: que tu estudio pase de `gallery.381studios.ar` a `<tu-nombre>.shots.ar` (por ejemplo `studio.shots.ar`), que `gallery.381studios.ar` siga vivo **solo para redirigir** (los links que ya mandaste a tus clientes siguen funcionando), y después crear las cuentas de las otras cuatro personas. **Hacelo en este orden y no saltees pasos.** Cada paso dice qué hacer, cómo comprobar que salió bien y cómo deshacerlo. No pases al paso siguiente si la comprobación falla.

**Antes de empezar (todo tiene que ser verdad):** la migración `0031` ya está aplicada en producción (el run de **Deploy** en verde), `shots.ar` es un dominio de **tu** cuenta de Cloudflare (zona activa), y tenés a mano este repositorio y `npx wrangler` con sesión iniciada. Los cambios de `wrangler.jsonc` y de `vars` se hacen con un cambio al repositorio que se mergea a `main` (corre **Deploy**); si preferís, pedime que te los prepare. **Un valor de `vars` nunca va entre comillas de más ni con espacios.**

Palabras que se repiten: *tu estudio* = el estudio #1, id `00000000-0000-4000-8000-000000000001`, subdominio `studio`. *Host viejo* = `gallery.381studios.ar`. *Host de Google* = `app.shots.ar` (una dirección fija y reservada que **no** es de ningún estudio: solo recibe la vuelta de Google).

### Paso 1. Copia de seguridad (no se saltea)

1. Exportá la base: `npx wrangler d1 export DB --remote --output backup-antes-de-shots.sql`. Guardá el archivo **fuera** del repositorio.
2. Anotá el *bookmark* de Time Travel de hoy: `npx wrangler d1 time-travel info DB`. Copiá el texto largo que dice `bookmark` en un papel o nota.
3. En Google Drive no hay nada que copiar: la app nunca escribe en tu Drive.

**Comprobá:** `backup-antes-de-shots.sql` pesa más de unos pocos KB y tiene líneas `INSERT INTO`. **Deshacer:** no hay nada que deshacer; para volver la base atrás usá `npx wrangler d1 time-travel restore DB --bookmark=<el que anotaste>` (cuidado: también borra lo que se haya guardado después).

### Paso 2. Tu acceso como administrador de tu estudio (antes de cambiar nada)

Hoy entrás al admin porque tu email es `ADMIN_EMAIL`. Con varias cuentas, **además** conviene que estés en la lista de admins de tu estudio (así no dependés de un solo camino):

```sh
npx wrangler d1 execute DB --remote --command "INSERT OR IGNORE INTO tenant_admins (email, tenant_id) VALUES ('tu@email.com', '00000000-0000-4000-8000-000000000001');"
```

(el email en minúsculas y sin espacios). **Comprobá:** `npx wrangler d1 execute DB --remote --command "SELECT * FROM tenant_admins;"` te muestra la fila. **Deshacer:** `DELETE FROM tenant_admins WHERE email = 'tu@email.com' AND tenant_id = '00000000-0000-4000-8000-000000000001';` (seguís entrando por `ADMIN_EMAIL`).

### Paso 3. Cloudflare: DNS, Access y Google (todavía nada cambia para tus clientes)

**3a. DNS comodín.** Cloudflare → la zona `shots.ar` → **DNS** → **Add record**: tipo `A`, nombre `*`, dirección `192.0.2.1` (una dirección de relleno: el Worker contesta antes de llegar), **Proxied** (nube naranja) **activada**. **Comprobá:** `nslookup studio.shots.ar` devuelve una dirección de Cloudflare. **Deshacer:** borrar ese registro.

**3b. Cloudflare Access.** Zero Trust → **Access controls** → **Applications** → **Configure** en `381 Galerías Admin` (la **misma** aplicación de siempre, así el `ACCESS_AUD` no cambia). **Add public hostname** tres veces, con subdominio `*`, dominio `shots.ar` y path `admin`, `api/admin` y `admin.data` (como en la sección 2, pero con `*.shots.ar`). **No borres los de `gallery.381studios.ar`.** En **Access policies**, editá la policy y en **Include → Emails** poné **los cinco emails** (el tuyo y los de las otras cuatro personas). **Importante:** esa misma policy protege también el host viejo, y **todos los administradores de todas las cuentas** tienen que estar en ella, o no pueden volver de Google (el callback pasa por Access). **Comprobá:** abrí `https://studio.shots.ar/admin` más adelante (paso 5): tiene que pedirte el login de Cloudflare. **Deshacer:** sacá los hostnames `*.shots.ar` y dejá solo tu email.

**3c. Google Cloud.** Google Auth Platform → **Clients** → tu cliente **Web application** → **Authorized redirect URIs** → **Add URI**: `https://app.shots.ar/admin/google/callback`. **Dejá también la vieja** (`https://gallery.381studios.ar/admin/google/callback`). **Comprobá:** quedan las dos URIs guardadas. **Deshacer:** borrar la nueva.

### Paso 4. Activar el modo multi-cuenta (el cambio de código/configuración)

En `wrangler.jsonc`:

1. En `routes`, **agregá** (no reemplaces las que están) dos **rutas de Worker** (no "Custom Domains": un dominio personalizado no admite comodines):
   `{ "pattern": "*.shots.ar/*", "zone_name": "shots.ar" }` y `{ "pattern": "app.shots.ar/*", "zone_name": "shots.ar" }`.
2. En `vars`, agregá `"TENANT_BASE_DOMAIN": "shots.ar"` y `"OAUTH_CALLBACK_ORIGIN": "https://app.shots.ar"`. **No pongas todavía** `LEGACY_HOST_REDIRECT` ni `TOKEN_V2_TENANT1`.
3. Mergeá a `main` y esperá el **Deploy** en verde.

**Efecto inmediato:** tu sitio viejo **sigue andando igual**: `gallery.381studios.ar` sigue siendo tu estudio (se reconoce por su "dominio propio" guardado en la base). Lo único que cambia: Conectar Google ahora vuelve por `app.shots.ar`, y las páginas del sitio viejo y de `studio.shots.ar` funcionan las dos. **Comprobá:** `https://gallery.381studios.ar/` abre tu portada; `https://studio.shots.ar/` abre **la misma** portada. **Deshacer:** revertí el commit (o sacá las dos variables y las dos rutas) y mergeá; todo vuelve a ser un solo estudio.

### Paso 5. Comprobar que tu estudio anda en su subdominio, y volver a conectar Google

1. Entrá a `https://studio.shots.ar/admin` (login de Cloudflare): ves tu panel y tus galerías. Abrí una galería pública y una foto en `https://studio.shots.ar/<tu-galería>`.
2. **Ajustes → Conectar Google** otra vez (desde `https://studio.shots.ar/admin/setup`). Elegís tu cuenta, aceptás solo lectura y volvés a `https://studio.shots.ar/admin` con el aviso de "conectado". Esto prueba el callback nuevo de punta a punta.
3. En **Ajustes** ves "Google conectado" y la última sincronización se actualiza en uno o dos minutos.

**Si falla:** "400" al conectar = la URI de Google (3c) o `OAUTH_CALLBACK_ORIGIN` está mal escrita; "401" = tu email no está en la policy de Access (3b) o en `tenant_admins` (paso 2). **No sigas** hasta que ande. **Deshacer:** el paso 4.

### Paso 6. Imágenes guardadas: copiar y después borrar las viejas (T7.3)

Seguí "Después del deploy de T7.3" (sección 8): **Paso 1: copiar** hasta "Pendientes (con error): 0", revisá el sitio (una galería, una portada, el logo) y recién entonces **Paso 2: borrar los archivos viejos ya copiados**. Confiá en el paso 2 solo con "copia distinta", "no comparables" y "con error" en 0. **Deshacer:** copiar no destruye nada; borrar lo viejo **no se deshace**, pero solo borra lo que ya tiene copia idéntica, y la app puede volver a generar lo que falte desde Drive.

### Paso 7. Dejar el host viejo solo para redirigir (T7.10)

Primero, **mirá que tus links sigan andando** con el host viejo todavía normal (paso 4 en pie). Después, en `vars` de `wrangler.jsonc`, agregá `"LEGACY_HOST_REDIRECT": "1"` (exactamente `1`; cualquier otro valor lo deja apagado) y mergeá.

**Qué hace:** `https://gallery.381studios.ar/<lo-que-sea>?<lo-que-sea>` responde un redireccionamiento permanente (308) a `https://studio.shots.ar/<lo-que-sea>?<lo-que-sea>`. Los links que ya mandaste a tus clientes siguen funcionando. La dirección de destino sale de tu estudio guardado en la base, **nunca** de lo que mande el navegador. Solo se redirige el host viejo de **tu** estudio: el de otras cuentas, o `studio.shots.ar`, no. Otros métodos que no son GET/HEAD (por ejemplo un formulario) reciben "421 Misdirected Request": **se pierde ese envío y hay que recargar la página**; un formulario enviado a otro host no llevaría sus cookies. **El callback de Google en el host viejo (`/admin/google/callback`) no se redirige** mientras sea el callback fijo (si pusiste `OAUTH_CALLBACK_ORIGIN` en el paso 4 ya no lo es, y entonces también se redirige).

**Qué no se redirige:** `/manifest.webmanifest` se sigue sirviendo en el host viejo (un redireccionamiento a otro origen rompe la instalación de la app en el teléfono). Los **archivos estáticos** (`/assets/*`, el ícono `favicon`, `robots.txt`) los contesta Cloudflare **antes** de que corra el Worker, así que **tampoco se redirigen** (siguen sirviéndose desde el host viejo; no es un problema para los links de galerías). Varias barras al principio de la ruta (`//algo`) se reducen a una.

**Lo que NO se mantiene al cambiar de host:** las cookies son por host. Un cliente que ya había puesto su PIN en `gallery.381studios.ar` **tiene que ponerlo otra vez** en `studio.shots.ar`; los "favoritos" guardados en su navegador y la sesión del admin tampoco pasan (volvés a entrar por Access). Las descargas y los links con firma (`/dl/...`) siguen valiendo en el host nuevo si no vencieron.

**Comprobá:** `curl -I "https://gallery.381studios.ar/algo?x=1"` muestra `HTTP/2 308` y `location: https://studio.shots.ar/algo?x=1`; abrí un link viejo de verdad (de un mail a un cliente) en una ventana privada: termina en `studio.shots.ar` y abre la galería. **Deshacer:** sacá la variable `LEGACY_HOST_REDIRECT` (o ponela en `0`) y mergeá. Un navegador no guarda el redireccionamiento (se manda `no-store`), así que el efecto desaparece en el siguiente pedido.

**Después (recomendado, en otro deploy):** cambiá `PUBLIC_ORIGIN` a `https://studio.shots.ar` para que los links, el QR y la tarjeta que genera la app usen el host nuevo (y `session.381studios.ar` redirija en un solo salto). Antes de hacerlo, verificá que `OAUTH_CALLBACK_ORIGIN` ya está puesto (paso 4): si no, el callback se movería con `PUBLIC_ORIGIN`. El redireccionamiento de `session.381studios.ar` se manda sin caché (`no-store`), así que al volver `PUBLIC_ORIGIN` atrás los navegadores no siguen yendo al host nuevo. **Deshacer:** volver `PUBLIC_ORIGIN` al valor anterior (efecto desde el siguiente pedido).

### Paso 8. Formato nuevo de los tokens de Google de tu estudio (solo cuando ya no haya vuelta atrás)

Poné `"TOKEN_V2_TENANT1": "1"` en `vars` **solamente** cuando el cambio de arriba lleve días funcionando y no pienses volver a una versión anterior. **Volver a una versión anterior después de esto obliga a reconectar Google** (la versión previa toma el formato nuevo por corrupto y te desconecta). **Comprobá:** en la próxima hora tu sitio sigue sincronizando. **Deshacer:** poner la variable en `0` o sacarla (los tokens ya escritos se siguen leyendo; solo se deja de escribir el formato nuevo); si ya habías vuelto a una versión vieja, tocá **Conectar Google** otra vez.

### Paso 9. Crear las otras cuatro cuentas

Con tu estudio ya estable en `studio.shots.ar`, entrá desde **`https://studio.shots.ar/admin/tenants`** (la pantalla **Estudios**; solo vos ves eso):

1. **Crear estudio** (nombre y una sola palabra de subdominio, por ejemplo `ana`).
2. En la ficha de cada estudio: **Administradores** → agregá el email de esa persona (en minúsculas; sin esto Access la deja entrar y el admin le responde 401), y el **tope de galerías** si querés ponerle uno.
3. Cada persona ya está en la policy de Access (paso 3b). Si una persona nueva **no** está, agregala ahí **antes** de avisarle.
4. Que cada persona entre a `https://<su-subdominio>.shots.ar/admin/setup`, toque **Conectar con Google** y elija **su** cuenta (verá el aviso "Google no verificó esta app": Avanzado → continuar).

**Comprobá:** cada persona ve su panel vacío y **no** ve nada de las otras; tu panel no cambia. **Deshacer:** en **Estudios**, eliminar ese estudio (hay que escribir su subdominio; borra sus datos y su carpeta de caché, **no** su Drive).

### Paso 10. Revisar el límite de CPU del plan gratis (el cron de cada minuto)

El plan Workers Free da **10 ms de CPU por ejecución**. El cron de cada minuto (T7.6) mira hasta 10 cuentas por minuto, y no se midió en la plataforma real. **Una vez con las cinco cuentas conectadas:** Cloudflare → **Workers & Pages** → tu Worker → **Metrics**: mirá **CPU time** (p99) y, en **Observability → Logs**, filtrá por errores de la ejecución programada ("Exceeded CPU Limit" / "exceededCpu"). Si ves esos errores de forma repetida: (1) probá con menos cuentas conectadas a la vez, o (2) pasá a **Workers Paid** (USD 5/mes) y en ese caso agregá además la variable `D1_QUERIES_PER_INVOCATION` (ver "El cron de un minuto"). **Deshacer:** nada que deshacer; es solo una revisión.

### Qué hacer si algo sale mal en cualquier momento (resumen de reversas)

| Si fallás en… | Volvé así |
| --- | --- |
| Paso 4 | Revertí el commit del paso 4 (sacás `TENANT_BASE_DOMAIN`, `OAUTH_CALLBACK_ORIGIN` y las rutas). Vuelve el modo de un solo estudio. |
| Paso 6 | Copiar es seguro de repetir. Borrar lo viejo no se deshace; las imágenes se regeneran desde Drive. |
| Paso 7 | Sacá `LEGACY_HOST_REDIRECT`; el host viejo vuelve a servir el sitio entero. |
| Paso 8 | Poné `TOKEN_V2_TENANT1` en `0`; si habías vuelto a una versión vieja, reconectá Google. |
| Datos | `npx wrangler d1 time-travel restore DB --bookmark=<el del paso 1>` (pierde todo lo guardado después). |

### Qué **no** está verificado (se descubre recién con la plataforma real)

- Que Cloudflare Access acepte el hostname comodín `*.shots.ar` con esos paths en la **misma** aplicación y que las cinco personas entren (los tests usan un Access simulado).
- Que `wrangler deploy` cree las rutas comodín `*.shots.ar/*` sin tocar las que ya existen, que el certificado universal cubra `*.shots.ar` en tu zona y cuánto tardan en propagar.
- El flujo de Google de punta a punta con la URI nueva y con cuentas distintas (los tests simulan a Google).
- Que un navegador real siga el 308 de un link viejo igual que `curl` (el código y los tests comprueban la respuesta, no un navegador).
- El límite de CPU del cron en el plan gratis (paso 10) y el costo real en filas escritas de D1 con cinco cuentas.
- Que un cliente con el PIN ya puesto en el host viejo lo tenga que escribir otra vez (es lo esperado por las cookies; no se probó con un navegador).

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
