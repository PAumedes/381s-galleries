/**
 * Administración de estudios (T7.8), solo para el dueño de la plataforma.
 * Mismas claves y marcadores que en.tenants.ts (test/i18n-split.test.ts).
 */
export const esTenants = {
  "admin.nav.tenants": "Estudios",
  "admin.meta.tenants": "Estudios",
  "admin.tenants.title": "Estudios",
  "admin.tenants.intro":
    "Cada estudio tiene su propia dirección, sus galerías, su conexión con Google y sus administradores. Solo vos, como dueño de la plataforma, ves esta pantalla.",
  "admin.tenants.empty": "Todavía no hay estudios.",
  "admin.tenants.create.title": "Nuevo estudio",
  "admin.tenants.create.name": "Nombre",
  "admin.tenants.create.subdomain": "Subdominio",
  "admin.tenants.create.subdomainHint":
    "Una sola palabra: letras sin tildes, números y guiones, hasta 32 caracteres. No incluyas el dominio. Quedará como {example}.",
  "admin.tenants.create.button": "Crear estudio",
  "admin.tenants.create.pending": "Creando…",
  "admin.tenants.owner": "Tu estudio",
  "admin.tenants.stat.host": "Dirección: {host}",
  "admin.tenants.stat.galleries": "Galerías: {count} de {max}",
  "admin.tenants.stat.galleriesNoCap": "Galerías: {count} (sin tope)",
  "admin.tenants.stat.google": "Google conectado: {state}",
  "admin.tenants.stat.yes": "sí",
  "admin.tenants.stat.no": "no",
  "admin.tenants.stat.admins": "Administradores: {count}",
  "admin.tenants.edit.title": "Datos del estudio",
  "admin.tenants.field.name": "Nombre",
  "admin.tenants.field.subdomain": "Subdominio",
  "admin.tenants.field.subdomainHint":
    "Cambiarlo rompe los links que ya compartieron: dejan de abrir.",
  "admin.tenants.field.customHost": "Dominio propio (opcional)",
  "admin.tenants.field.customHostHint":
    "Solo el nombre, por ejemplo fotos.estudio.com. Vacío = usa el subdominio. El dominio tiene que apuntar a esta plataforma.",
  "admin.tenants.field.customHostLocked":
    "El dominio del estudio principal no se cambia desde acá.",
  "admin.tenants.field.max": "Tope de galerías",
  "admin.tenants.field.maxHint":
    "Vacío = sin tope. Cuentan todas las galerías, también las archivadas: para hacer lugar hay que eliminar una.",
  "admin.tenants.save": "Guardar",
  "admin.tenants.saving": "Guardando…",
  "admin.tenants.admins.title": "Administradores",
  "admin.tenants.admins.none":
    "Sin administradores: nadie puede entrar a este estudio.",
  "admin.tenants.admins.ownerNote":
    "El mail configurado como dueño (ADMIN_EMAIL) siempre entra al estudio principal.",
  "admin.tenants.admins.email": "Email",
  "admin.tenants.admins.add": "Agregar",
  "admin.tenants.admins.adding": "Agregando…",
  "admin.tenants.admins.remove": "Quitar",
  "admin.tenants.admins.removeLabel": "Quitar a {email}",
  "admin.tenants.admins.accessNote":
    "Además de acá, la persona tiene que estar en la política de Cloudflare Access.",
  "admin.tenants.delete.title": "Eliminar estudio",
  "admin.tenants.delete.warn":
    "Borra para siempre todas sus galerías, fotos en caché, clientes, estadísticas, ajustes y su conexión con Google. No toca nada en Google Drive. No se puede deshacer.",
  "admin.tenants.delete.confirm":
    "Para confirmar, escribí el subdominio: {subdomain}",
  "admin.tenants.delete.button": "Eliminar estudio",
  "admin.tenants.delete.pending": "Eliminando…",
  "admin.tenants.delete.continue": "Seguir eliminando",
  "admin.tenants.delete.progress":
    "Eliminando… {rows} registros y {objects} archivos borrados hasta ahora ({steps} pasos). No cierres la página.",
  "admin.tenants.delete.done":
    "Estudio eliminado: {rows} registros y {objects} archivos borrados ({steps} pasos).",
  "admin.tenants.delete.noProgress":
    "No avanza: se detuvo solo. No se perdió nada; podés volver a intentar más tarde.",
  "admin.tenants.delete.ownerNote":
    "El estudio principal no se puede eliminar.",
  "admin.tenants.msg.created":
    "Estudio «{name}» creado. Agregá un administrador para que pueda entrar.",
  "admin.tenants.msg.saved": "Cambios guardados.",
  "admin.tenants.msg.adminAdded": "Administrador agregado.",
  "admin.tenants.msg.adminRemoved": "Administrador quitado.",
  "admin.tenants.msg.deleting": "Eliminando…",
  "admin.tenants.msg.deleted": "Estudio eliminado.",
  "admin.tenants.msg.nameInvalid":
    "El nombre tiene que tener entre 1 y {max} caracteres, sin caracteres de control.",
  "admin.tenants.msg.subdomainInvalid":
    "Usá una sola palabra con letras sin tildes, números y guiones (hasta 32), sin puntos ni dominio.",
  "admin.tenants.msg.subdomainReserved": "Esa palabra está reservada.",
  "admin.tenants.msg.subdomainTaken": "Ese subdominio ya está en uso.",
  "admin.tenants.msg.hostInvalid":
    "Escribí solo el nombre del dominio (por ejemplo fotos.estudio.com), sin https://, puerto, barra final ni acentos.",
  "admin.tenants.msg.hostInBase":
    "Ese dominio pertenece a la plataforma: para eso usá el subdominio.",
  "admin.tenants.msg.hostReserved": "Ese dominio ya redirige a otra parte.",
  "admin.tenants.msg.hostTaken": "Ese dominio ya lo usa otro estudio.",
  "admin.tenants.msg.hostOwnerLocked":
    "El dominio del estudio principal no se cambia desde acá.",
  "admin.tenants.msg.maxInvalid":
    "Dejalo vacío (sin tope) o escribí un número entero de 0 en adelante.",
  "admin.tenants.msg.emailInvalid": "Escribí un email válido.",
  "admin.tenants.msg.lastAdmin":
    "No se puede quitar al último administrador: el estudio quedaría sin acceso.",
  "admin.tenants.msg.adminNotFound":
    "Ese email no es administrador de este estudio.",
  "admin.tenants.msg.confirmMismatch":
    "No coincide con el subdominio del estudio.",
  "admin.tenants.msg.ownerProtected":
    "El estudio principal no se puede eliminar.",
  "admin.tenants.msg.deleteFailed":
    "No se pudo terminar de eliminar (falló un servicio). No se perdió nada más: volvé a enviar para continuar.",
  "admin.tenants.msg.deleteStuck":
    "No se pudo avanzar: algo todavía depende de este estudio y no se puede borrar solo. No se perdió nada. Probá de nuevo más tarde o avisá al soporte.",
  "admin.tenants.msg.noBaseDomain":
    "Falta configurar el dominio base de la plataforma (TENANT_BASE_DOMAIN).",
} as const;
