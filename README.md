# Inventario MIQUIPOS (PWA)

App para celular: **escanear código → datos → foto ambientada (sin fondo + mejorada) → subir a MIQUIPOS o exportar ZIP**.

**Probar:** https://miqui1995.github.io/inventario-miquipos/

- Sin iniciar sesión: los productos se guardan en el celular y se exportan desde *Registrados*:
  - **Plantilla Excel**: el mismo formato de `plantilla_productos.xlsx` del POS → *Productos → Importar → Excel*.
  - **ZIP con fotos**: plantilla + `fotos/` + `inventario.csv` → *Productos → Importar → .zip* (sube también las fotos y no duplica stock).
- Con sesión (Ajustes → dirección `https://<tu-pos>/api` + usuario admin): sube directo al POS.
- La primera foto con "Quitar fondo" descarga el modelo de IA (~40 MB) y queda en caché.

MIQUITEC SAS
