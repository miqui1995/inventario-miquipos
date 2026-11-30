# Inventario MIQUIPOS (PWA)

App para celular: **escanear código → datos → foto ambientada (sin fondo + mejorada) → subir a MIQUIPOS o exportar ZIP**.

**Probar:** https://miqui1995.github.io/inventario-miquipos/

- Sin iniciar sesión: los productos se guardan en el celular → *Registrados → Exportar plantilla* (ZIP con CSV + fotos) → en MIQUIPOS: *Productos → Importar → .zip*.
- Con sesión (Ajustes → dirección `https://<tu-pos>/api` + usuario admin): sube directo al POS.
- La primera foto con "Quitar fondo" descarga el modelo de IA (~40 MB) y queda en caché.

MIQUITEC SAS
