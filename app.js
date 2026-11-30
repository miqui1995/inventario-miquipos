// =============================================================
//  PWA Inventario POS — MIQUITEC
//  Escanear → datos → foto (quitar fondo + mejorar) → guardar local → subir al POS
// =============================================================

const $ = (id) => document.getElementById(id);
const BG_REMOVAL_URL = "https://cdn.jsdelivr.net/npm/@imgly/background-removal@1/+esm";
const FOTO_LADO = 800;        // px del lado de la foto final (cuadrada)
const FOTO_CALIDAD = 0.85;    // calidad WebP/JPEG

// ---------------- Configuración ----------------
const CFG_KEY = "inv-pos-cfg";
// Si la app se abre desde el propio POS (…/inventario/), la API está en el mismo servidor
const urlAuto = location.hostname.endsWith("github.io") || location.protocol === "file:" ? "" : location.origin + "/api";
const cfgDefault = { url: urlAuto, token: "", user: "", nombreUser: "", get: "/mobile/producto/{codigo}", post: "/mobile/ingreso", usuario: "", auto: true };
let cfg = { ...cfgDefault, ...JSON.parse(localStorage.getItem(CFG_KEY) || "{}") };
const guardarCfg = () => localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
const uuid = () => crypto.randomUUID ? crypto.randomUUID()
  : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); });
const listo = () => cfg.url && cfg.token;

function cargarCfgUI() {
  $("c-url").value = cfg.url; $("c-user").value = cfg.user; $("c-get").value = cfg.get;
  $("c-post").value = cfg.post; $("c-usuario").value = cfg.usuario; $("c-auto").checked = cfg.auto;
  pintarSesion();
}
function pintarSesion() {
  const ok = !!cfg.token;
  $("sesion").className = "msg " + (ok ? "o" : "w");
  $("sesion").textContent = ok ? `Conectado como ${cfg.nombreUser || cfg.user}` : "Sin sesión: los productos se guardan en el celular y puedes exportarlos.";
  $("btnLogin").classList.toggle("hide", ok); $("btnLogout").classList.toggle("hide", !ok);
  $("c-pass").parentElement && ($("c-pass").style.display = ok ? "none" : "");
}
function leerCfgUI() {
  cfg = { ...cfg,
    url: $("c-url").value.trim().replace(/\/+$/, ""), user: $("c-user").value.trim(),
    get: $("c-get").value.trim() || cfgDefault.get, post: $("c-post").value.trim() || cfgDefault.post,
    usuario: $("c-usuario").value.trim(), auto: $("c-auto").checked,
  };
  guardarCfg();
}
const headers = () => (cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {});
function sesionVencida() {
  cfg.token = ""; guardarCfg(); pintarSesion();
  msg("msgSync", "La sesión venció. Ve a Ajustes e inicia sesión de nuevo; los productos siguen guardados.", "w");
}

// ---------------- IndexedDB ----------------
let db;
function abrirDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("inventario-pos", 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore("productos", { keyPath: "id" });
      s.createIndex("codigo", "codigo"); s.createIndex("estado", "estado");
    };
    r.onsuccess = () => { db = r.result; res(); };
    r.onerror = () => rej(r.error);
  });
}
function tx(modo, fn) {
  return new Promise((res, rej) => {
    let t, out;
    try { t = db.transaction("productos", modo); out = fn(t.objectStore("productos")); }
    catch (e) { return rej(e); }
    const falla = (ev) => rej(out?.error || t.error || ev?.target?.error || new Error("No se pudo guardar en el celular"));
    if (out) out.onerror = falla;
    t.oncomplete = () => res(out?.result ?? out); t.onerror = falla; t.onabort = falla;
  });
}
// Las fotos se guardan como bytes (ArrayBuffer): algunos navegadores no guardan Blob en IndexedDB
async function aDisco(p) {
  const q = { ...p };
  if (q.foto instanceof Blob) q.foto = { tipo: q.foto.type || "image/jpeg", bytes: await q.foto.arrayBuffer() };
  delete q.fotoOriginal;
  return q;
}
function deDisco(p) {
  if (p && p.foto && p.foto.bytes) p.foto = new Blob([p.foto.bytes], { type: p.foto.tipo });
  return p;
}
const dbPut = async (p) => { const q = await aDisco(p); return tx("readwrite", (s) => s.put(q)); };
const dbDel = (id) => tx("readwrite", (s) => s.delete(id));
const dbGet = async (id) => deDisco(await tx("readonly", (s) => s.get(id)));
const dbAll = async () => (await tx("readonly", (s) => s.getAll())).map(deDisco);
async function dbPorCodigo(codigo) {
  return (await dbAll()).filter((p) => p.codigo === codigo).sort((a, b) => b.fecha - a.fecha)[0];
}

// ---------------- Mensajes ----------------
function msg(el, texto, tipo = "i") { $(el).innerHTML = texto ? `<div class="msg ${tipo}">${texto}</div>` : ""; }

// ---------------- Navegación ----------------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => irA(b.dataset.v)));
function irA(v) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  ["escanear", "lista", "ajustes"].forEach((x) => $("v-" + x).classList.toggle("hide", x !== v));
  if (v === "lista") pintarLista();
  if (v !== "escanear") detenerScan();
}

// ---------------- Red ----------------
function pintarRed() {
  $("net").textContent = navigator.onLine ? "● En línea" : "○ Sin conexión";
  if (navigator.onLine && cfg.auto && listo()) sincronizar(true);
}
addEventListener("online", pintarRed); addEventListener("offline", pintarRed);

// ---------------- Escáner ----------------
let scanner = null, escaneando = false;
function crearScanner() {
  const F = Html5QrcodeSupportedFormats;
  scanner ??= new Html5Qrcode("reader", {
    verbose: false,
    formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE],
    experimentalFeatures: { useBarCodeDetectorIfSupported: true },
  });
}
async function iniciarScan() {
  if (!window.Html5Qrcode) return msg("msgScan", "No se pudo cargar el lector. Abre la app una vez con internet.", "e");
  crearScanner();
  // En http (red local sin certificado) el navegador no permite la cámara en vivo: se lee el código desde una foto
  if (!window.isSecureContext) return $("scanFoto").click();
  try {
    await scanner.start({ facingMode: "environment" },
      { fps: 12, qrbox: (w, h) => ({ width: Math.min(w * 0.85, 320), height: Math.min(h * 0.45, 160) }) },
      (texto) => { vibrar(); detenerScan(); abrirProducto(texto.trim()); }, () => {});
    escaneando = true; $("btnScan").classList.add("hide"); $("btnStop").classList.remove("hide");
    msg("msgScan", "Apunta al código de barras…");
  } catch (e) {
    msg("msgScan", "No se pudo abrir la cámara: " + (e?.message || e) + ". Revisa los permisos (la app debe abrirse por https).", "e");
  }
}
async function detenerScan() {
  if (scanner && escaneando) { try { await scanner.stop(); } catch {} }
  escaneando = false; $("btnScan").classList.remove("hide"); $("btnStop").classList.add("hide");
}
const vibrar = () => navigator.vibrate?.(80);
$("scanFoto").onchange = async (e) => {
  const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
  msg("msgScan", "Leyendo código de la foto…");
  try { const t = await scanner.scanFile(f, false); vibrar(); abrirProducto(t.trim()); }
  catch { msg("msgScan", "No se encontró el código en la foto. Acércate más, con buena luz, o escríbelo a mano.", "w"); }
};
$("btnScan").onclick = iniciarScan;
$("btnStop").onclick = () => { detenerScan(); msg("msgScan", ""); };
$("btnBuscar").onclick = () => { const c = $("codigoManual").value.trim(); if (c) abrirProducto(c); };
$("codigoManual").addEventListener("keydown", (e) => { if (e.key === "Enter") $("btnBuscar").click(); });

// ---------------- Producto ----------------
let actual = null; // { id, existeEnSistema, fotoOriginal, foto }

async function abrirProducto(codigo) {
  $("codigoManual").value = "";
  actual = { id: uuid(), codigo, existeEnSistema: false, fotoOriginal: null, foto: null };
  limpiarForm(); $("f-codigo").value = codigo;
  msg("msgScan", `Código <b>${codigo}</b> — buscando…`);

  // 1) ¿Ya está registrado en este celular?
  const local = await dbPorCodigo(codigo);
  if (local) {
    llenarForm(local); actual.existeEnSistema = local.existeEnSistema;
    actual.fotoOriginal = local.fotoOriginal || null; actual.foto = local.foto || null; mostrarFotos();
    msg("msgScan", `Ya registraste este producto en este celular (${local.estado}). Se creará un nuevo ingreso de cantidad.`, "w");
  }

  // 2) ¿Existe en el sistema POS?
  if (listo() && navigator.onLine) {
    try {
      const r = await fetch(cfg.url + cfg.get.replace("{codigo}", encodeURIComponent(codigo)), { headers: headers() });
      if (r.status === 401) { sesionVencida(); throw new Error("sesión vencida"); }
      if (r.ok) {
        const d = await r.json(); const p = d.data || d.producto || d;
        llenarForm({ nombre: p.nombre, categoria: p.categoria, costo: p.precio_costo ?? p.costo, precio: p.precio_venta ?? p.precio });
        actual.existeEnSistema = true; actual.urlFotoSistema = p.foto_url || p.imagen || null;
        msg("msgScan", `✔ <b>${p.nombre || codigo}</b> ya existe en el sistema${p.stock != null ? ` (stock actual: ${p.stock})` : ""}. Solo ingresa la cantidad; la foto es opcional.`, "o");
      } else if (r.status === 404) {
        if (!local) msg("msgScan", `Producto nuevo: <b>${codigo}</b>. Completa los datos.`, "i");
      } else throw new Error("HTTP " + r.status);
    } catch (e) {
      if (!local) msg("msgScan", `No se pudo consultar el sistema (${e.message}). Puedes registrarlo igual y se subirá después.`, "w");
    }
  } else if (!local) {
    msg("msgScan", `Código <b>${codigo}</b>. ${listo() ? "Sin conexión con el POS: se guardará y subirá después." : "Sin sesión en el POS: se guardará en el celular (inicia sesión en Ajustes para validar y subir)."}`, "i");
  }

  $("form").classList.remove("hide");
  setTimeout(() => ($("f-nombre").value ? $("f-cantidad") : $("f-nombre")).focus(), 50);
  $("form").scrollIntoView({ behavior: "smooth" });
}

function limpiarForm() {
  ["f-nombre", "f-categoria", "f-costo", "f-precio"].forEach((i) => ($(i).value = ""));
  $("f-cantidad").value = 1; $("pv").classList.add("hide"); $("btnReproc").classList.add("hide");
  $("procWrap").classList.add("hide"); msg("msgForm", ""); $("btnFoto").textContent = "📸 Tomar foto";
}
function llenarForm(p) {
  if (p.nombre) $("f-nombre").value = p.nombre;
  if (p.categoria) $("f-categoria").value = p.categoria;
  if (p.costo != null) $("f-costo").value = p.costo;
  if (p.precio != null) $("f-precio").value = p.precio;
}
function mostrarFotos() {
  if (!actual?.foto) return;
  $("imgOrig").src = URL.createObjectURL(actual.fotoOriginal || actual.foto);
  $("imgProc").src = URL.createObjectURL(actual.foto);
  $("pv").classList.remove("hide"); $("btnReproc").classList.toggle("hide", !actual.fotoOriginal);
  $("btnFoto").textContent = "📸 Cambiar foto";
}

$("btnCancelar").onclick = () => { actual = null; $("form").classList.add("hide"); msg("msgScan", ""); window.scrollTo({ top: 0 }); };
$("f-foto").onchange = $("f-galeria").onchange = async (e) => {
  const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
  if (!actual) return msg("msgScan", "Primero escanea o escribe el código del producto.", "w");
  progresoFoto("Leyendo foto…", 0.02);
  try { actual.fotoOriginal = await reducir(f, 1600); }
  catch (err) { console.error(err); actual.fotoOriginal = f; }
  // Muestra la foto de una vez; el procesamiento la reemplaza cuando termine
  actual.foto = actual.fotoOriginal; mostrarFotos();
  await procesarActual();
};
$("btnReproc").onclick = () => procesarActual();
$("btnOmitir").onclick = () => procesarActual({ sinFondo: true });

let procId = 0, procesando = false;
const LIMITE_MS = 120000; // si el quitafondo tarda más de 2 min, se usa la foto sin quitar fondo
function progresoFoto(t, p, tipo = "i") {
  $("procWrap").classList.remove("hide"); $("procTxt").className = "msg " + tipo;
  $("procTxt").textContent = t; $("procBar").style.width = Math.round(p * 100) + "%";
}
async function procesarActual({ sinFondo = false } = {}) {
  if (!actual?.fotoOriginal) return;
  const id = ++procId; procesando = true;
  const quitarFondo = $("optFondo").checked && !sinFondo, mejorar = $("optMejorar").checked;
  $("btnOmitir").classList.toggle("hide", !quitarFondo);
  try {
    const trabajo = ambientarFoto(actual.fotoOriginal, {
      quitarFondo, mejorar, progreso: (t, p) => { if (id === procId) progresoFoto(t, p); },
    });
    const limite = new Promise((_, rej) => setTimeout(() => rej(new Error("tardó demasiado")), LIMITE_MS));
    const res = await Promise.race([trabajo, limite]);
    if (id !== procId) return; // otro proceso más reciente (p. ej. "Omitir")
    actual.foto = res; mostrarFotos(); $("procWrap").classList.add("hide");
  } catch (err) {
    if (id !== procId) return;
    console.error(err);
    if (quitarFondo) { // reintenta solo mejorando, sin quitar fondo
      progresoFoto("No se pudo quitar el fondo (" + (err.message || err) + "). Se usa la foto mejorada.", 1, "w");
      try { actual.foto = await ambientarFoto(actual.fotoOriginal, { quitarFondo: false, mejorar, progreso() {} }); } catch { actual.foto = actual.fotoOriginal; }
      mostrarFotos();
    } else { actual.foto = actual.fotoOriginal; mostrarFotos(); progresoFoto("No se pudo procesar la foto; se guardará la original.", 1, "w"); }
  } finally { if (id === procId) { procesando = false; $("btnOmitir").classList.add("hide"); } }
}

$("form").onsubmit = async (e) => {
  e.preventDefault();
  try { await guardarProducto(); }
  catch (err) { console.error(err); anotarError("Guardar: " + (err?.message || err?.name || err));
    msg("msgForm", "No se pudo guardar: " + (err?.message || err?.name || "error desconocido") + ". Mándale esta captura a soporte.", "e"); }
};
async function guardarProducto() {
  msg("msgForm", "");
  if (!actual) return msg("msgForm", "Primero escanea o escribe el código del producto.", "e");
  if (procesando) { procId++; procesando = false; $("procWrap").classList.add("hide"); } // guarda con la foto que ya tiene
  const p = {
    id: actual.id, codigo: actual.codigo,
    nombre: $("f-nombre").value.trim(), categoria: $("f-categoria").value.trim(),
    costo: numero($("f-costo").value), precio: numero($("f-precio").value),
    cantidad: parseInt(String($("f-cantidad").value).replace(/\D/g, ""), 10) || 0,
    foto: actual.foto, fotoOriginal: null, // no guardamos la original para ahorrar espacio
    existeEnSistema: actual.existeEnSistema, usuario: cfg.usuario,
    estado: "pendiente", error: "", fecha: Date.now(),
  };
  const falta = [];
  if (!p.nombre) falta.push("nombre");
  if (p.precio == null || isNaN(p.precio)) falta.push("precio de venta");
  if (falta.length) { msg("msgForm", "Falta: " + falta.join(" y ") + ".", "e"); $(falta[0] === "nombre" ? "f-nombre" : "f-precio").focus(); return; }
  if (p.costo != null && isNaN(p.costo)) p.costo = null;
  $("btnGuardar").disabled = true; $("btnGuardar").textContent = "Guardando…";
  try { await dbPut(p); } finally { $("btnGuardar").disabled = false; $("btnGuardar").textContent = "💾 Guardar"; }
  vibrar();
  actual = null; $("form").classList.add("hide"); limpiarForm(); actualizarContadores();
  msg("msgScan", `✔ <b>${p.nombre}</b> guardado (${p.cantidad} und). Escanea el siguiente.`, "o");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (navigator.onLine && cfg.auto && listo()) sincronizar(true);
}
// Precios a la colombiana: "3.200", "3200", "$ 3.200", "1.500,50", "1500.5"
function numero(v) {
  v = String(v ?? "").replace(/[$\s]/g, "");
  if (!v) return null;
  if (v.includes(",") && v.includes(".")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  else if (/^\d{1,3}(,\d{3})+$/.test(v)) v = v.replace(/,/g, "");
  else v = v.replace(",", ".");
  const n = Number(v); return isNaN(n) ? NaN : n;
}

// =============================================================
//  AMBIENTAR FOTO: quitar fondo + mejorar + encuadrar en blanco
// =============================================================
let bgLib = null;
async function ambientarFoto(blob, { quitarFondo, mejorar, progreso }) {
  let img = blob;
  if (quitarFondo) {
    progreso("Descargando el quitafondo (solo la primera vez; mejor con WiFi)…", 0.03);
    bgLib ??= await import(BG_REMOVAL_URL);
    progreso("Preparando IA…", 0.06);
    img = await bgLib.removeBackground(blob, {
      model: "isnet_quint8",
      output: { format: "image/png" },
      progress: (key, cur, total) => {
        if (key.startsWith("fetch")) progreso("Descargando modelo de IA…", 0.05 + 0.6 * (cur / total || 0));
        else progreso("Quitando fondo…", 0.7);
      },
    });
  }
  progreso(mejorar ? "Mejorando imagen…" : "Encuadrando…", 0.85);
  const bmp = await createImageBitmap(img);
  let c = lienzo(bmp.width, bmp.height); let ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  let datos = ctx.getImageData(0, 0, c.width, c.height);

  // Recorte ajustado al producto (solo si hay transparencia)
  let caja = { x: 0, y: 0, w: c.width, h: c.height };
  if (quitarFondo) caja = cajaOpaca(datos) || caja;

  if (mejorar) { autoNiveles(datos); enfocar(datos, 0.35); ctx.putImageData(datos, 0, 0); }

  // Lienzo final cuadrado, fondo blanco, 8% de margen, sombra suave
  const out = lienzo(FOTO_LADO, FOTO_LADO); const o = out.getContext("2d");
  o.fillStyle = "#ffffff"; o.fillRect(0, 0, FOTO_LADO, FOTO_LADO);
  const margen = quitarFondo ? FOTO_LADO * 0.08 : 0;
  const esc = quitarFondo
    ? Math.min((FOTO_LADO - 2 * margen) / caja.w, (FOTO_LADO - 2 * margen) / caja.h)
    : Math.max(FOTO_LADO / caja.w, FOTO_LADO / caja.h); // sin quitar fondo: recorte cuadrado centrado
  const w = caja.w * esc, h = caja.h * esc, x = (FOTO_LADO - w) / 2, y = (FOTO_LADO - h) / 2;
  if (quitarFondo) { o.shadowColor = "rgba(0,0,0,.18)"; o.shadowBlur = 24; o.shadowOffsetY = 10; }
  o.imageSmoothingQuality = "high";
  o.drawImage(c, caja.x, caja.y, caja.w, caja.h, x, y, w, h);
  progreso("Listo", 1);
  return aBlob(out);
}

function lienzo(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
async function aBlob(c) {
  let b = await new Promise((r) => c.toBlob(r, "image/webp", FOTO_CALIDAD));
  if (!b || b.type !== "image/webp") b = await new Promise((r) => c.toBlob(r, "image/jpeg", FOTO_CALIDAD));
  return b;
}
async function reducir(file, max) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { bmp = await createImageBitmap(file); }
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = lienzo(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
}
function cajaOpaca({ data, width, height }) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    if (data[(y * width + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
// Ajuste de luz y contraste por luminancia (igual en los 3 canales: no altera los colores)
function autoNiveles(img) {
  const d = img.data, hist = new Uint32Array(256); let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 20) { hist[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++; n++; }
  if (!n) return;
  const pct = (p) => { let s = 0, t = n * p; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= t) return v; } return 255; };
  let lo = pct(0.01), hi = pct(0.99);
  const gan = Math.min(1.6, 255 / Math.max(hi - lo, 1)); // limita el estiramiento para no exagerar
  const centro = (lo + hi) / 2;
  const SAT = 1.1;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] <= 20) continue;
    let r = (d[i] - centro) * gan + 128, g = (d[i + 1] - centro) * gan + 128, b = (d[i + 2] - centro) * gan + 128;
    const gris = 0.299 * r + 0.587 * g + 0.114 * b;
    d[i] = gris + (r - gris) * SAT; d[i + 1] = gris + (g - gris) * SAT; d[i + 2] = gris + (b - gris) * SAT;
  }
}
// Enfoque (unsharp simple con kernel 3x3)
function enfocar(img, a) {
  const { width: w, height: h, data: d } = img, src = new Uint8ClampedArray(d), c = 1 + 4 * a;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4; if (src[i + 3] <= 20) continue;
    for (let k = 0; k < 3; k++)
      d[i + k] = c * src[i + k] - a * (src[i + k - 4] + src[i + k + 4] + src[i + k - w * 4] + src[i + k + w * 4]);
  }
}

// =============================================================
//  SINCRONIZAR CON EL SISTEMA POS
// =============================================================
let sincronizando = false;
async function sincronizar(silencioso = false) {
  if (sincronizando) return;
  if (!listo()) { if (!silencioso) msg("msgSync", "Inicia sesión en Ajustes para subir al POS, o usa Exportar plantilla.", "w"); return; }
  if (!navigator.onLine) { if (!silencioso) msg("msgSync", "Sin internet. Se subirán cuando vuelva la conexión.", "w"); return; }
  const pend = (await dbAll()).filter((p) => p.estado !== "subido").sort((a, b) => a.fecha - b.fecha);
  if (!pend.length) { if (!silencioso) msg("msgSync", "No hay productos pendientes.", "o"); return; }
  sincronizando = true; $("btnSync").disabled = true; let ok = 0, err = 0;
  for (const [i, p] of pend.entries()) {
    msg("msgSync", `Subiendo ${i + 1} de ${pend.length}: ${p.nombre}…`);
    try {
      const fd = new FormData();
      fd.append("id_local", p.id); fd.append("codigo", p.codigo); fd.append("nombre", p.nombre);
      fd.append("categoria", p.categoria || ""); fd.append("precio_costo", p.costo ?? "");
      fd.append("precio_venta", p.precio ?? ""); fd.append("cantidad", p.cantidad);
      fd.append("usuario", p.usuario || ""); fd.append("fecha", new Date(p.fecha).toISOString());
      if (p.foto) fd.append("foto", p.foto, `${p.codigo}.${p.foto.type === "image/webp" ? "webp" : "jpg"}`);
      const r = await fetch(cfg.url + cfg.post, { method: "POST", headers: headers(), body: fd });
      if (r.status === 401) { sesionVencida(); break; }
      if (!r.ok) { let t = await r.text(); try { t = JSON.parse(t).error || t; } catch {} throw new Error(`${r.status}: ${String(t).slice(0, 140)}`); }
      p.estado = "subido"; p.error = ""; ok++;
    } catch (e) { p.estado = "error"; p.error = e.message; err++; }
    await dbPut(p);
  }
  sincronizando = false; $("btnSync").disabled = false; actualizarContadores();
  if (!$("v-lista").classList.contains("hide")) pintarLista();
  msg("msgSync", `Subidos: ${ok}${err ? ` · Con error: ${err} (toca un producto para ver el detalle)` : ""}`, err ? "w" : "o");
}
$("btnSync").onclick = () => sincronizar(false);

// =============================================================
//  EXPORTAR: plantilla Excel de MIQUIPOS (igual a "Descargar plantilla")
//  y ZIP con la plantilla + fotos + inventario.csv (para importar con fotos)
// =============================================================
const COLS = [ // mismas columnas, títulos y anchos que backend/services/excel_products.py
  ["Código", 15], ["Nombre *", 40], ["Categoría", 20], ["Precio Venta *", 15], ["Costo", 12],
  ["Stock Inicial", 14], ["Stock Mínimo", 14], ["Unidad (und/kg/l)", 18], ["IVA %", 10], ["Activo (SI/NO)", 16]];
const NOTA = "Los campos con * son obligatorios. Precio y Costo en números sin puntos de miles ni símbolos ($). Activo: SI o NO. IVA: 0, 5 o 19.";

// Un renglón por código: si se escaneó varias veces, se suman las cantidades y se toman los datos más recientes
function agruparPorCodigo(lista) {
  const m = new Map();
  for (const p of [...lista].sort((a, b) => a.fecha - b.fecha)) {
    const g = m.get(p.codigo);
    if (!g) m.set(p.codigo, { ...p, cantidad: p.cantidad || 0 });
    else Object.assign(g, {
      nombre: p.nombre || g.nombre, categoria: p.categoria || g.categoria,
      precio: p.precio ?? g.precio, costo: p.costo ?? g.costo, foto: p.foto || g.foto,
      cantidad: (g.cantidad || 0) + (p.cantidad || 0),
    });
  }
  return [...m.values()];
}

async function crearPlantillaXlsx(productos) {
  const x = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const col = (i) => String.fromCharCode(65 + i);
  const txt = (ref, v, s) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  const num = (ref, v, s) => (v == null || v === "" || isNaN(v)) ? `<c r="${ref}" s="${s}"/>` : `<c r="${ref}" s="${s}"><v>${Number(v)}</v></c>`;
  let filas = `<row r="1" ht="30" customHeight="1">${COLS.map((c, i) => txt(col(i) + 1, c[0], 1)).join("")}</row>`;
  filas += `<row r="2" ht="25" customHeight="1">${txt("A2", NOTA, 2)}${COLS.slice(1).map((_, i) => `<c r="${col(i + 1)}2" s="2"/>`).join("")}</row>`;
  let r = 3;
  for (const p of productos) {
    filas += `<row r="${r}">` + [
      txt("A" + r, p.codigo, 5), txt("B" + r, p.nombre, 3), txt("C" + r, p.categoria || "", 3),
      num("D" + r, p.precio, 4), num("E" + r, p.costo, 4), num("F" + r, p.cantidad, 3),
      `<c r="G${r}" s="3"/>`, txt("H" + r, "und", 3), num("I" + r, 0, 3), txt("J" + r, "SI", 3),
    ].join("") + "</row>";
    r++;
  }
  for (let k = 0; k < 20; k++, r++) filas += `<row r="${r}">${COLS.map((_, i) => `<c r="${col(i)}${r}" s="3"/>`).join("")}</row>`;
  const hoja = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${COLS.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c[1]}" customWidth="1"/>`).join("")}</cols>
<sheetData>${filas}</sheetData><mergeCells count="1"><mergeCell ref="A2:J2"/></mergeCells></worksheet>`;
  const estilos = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><i/><sz val="9"/><color rgb="FF1E40AF"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E40AF"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf fontId="2" fillId="3" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="164" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="49" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const z = new JSZip();
  z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Productos" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  z.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  z.file("xl/styles.xml", estilos);
  z.file("xl/worksheets/sheet1.xml", hoja);
  return z.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

async function productosParaExportar() {
  const todos = (await dbAll()).sort((a, b) => a.fecha - b.fecha);
  if (!todos.length) { msg("msgSync", "No hay productos para exportar.", "w"); return null; }
  if (!window.JSZip) { msg("msgSync", "Falta cargar una librería: abre la app una vez con internet.", "e"); return null; }
  return todos;
}
const hoy = () => new Date().toISOString().slice(0, 10);

$("btnExportXlsx").onclick = async () => {
  try {
    const todos = await productosParaExportar(); if (!todos) return;
    const filas = agruparPorCodigo(todos);
    descargar(await crearPlantillaXlsx(filas), `plantilla_productos_${hoy()}.xlsx`);
    msg("msgSync", `Plantilla con ${filas.length} productos. En MIQUIPOS: Productos → Importar → Excel.`, "o");
  } catch (e) { anotarError("Exportar Excel: " + e.message); msg("msgSync", "No se pudo exportar: " + e.message, "e"); }
};

$("btnExport").onclick = async () => {
  try {
    const todos = await productosParaExportar(); if (!todos) return;
    const zip = new JSZip(), filas = agruparPorCodigo(todos);
    // Plantilla Excel (igual a la del POS) + fotos con el código como nombre
    zip.file("plantilla_productos.xlsx", await crearPlantillaXlsx(filas));
    for (const p of filas) if (p.foto) zip.file(`fotos/${p.codigo}.${p.foto.type === "image/webp" ? "webp" : "jpg"}`, p.foto);
    // inventario.csv con un renglón por registro (id_local evita sumar dos veces si se importa de nuevo)
    const esc = (v) => { v = v == null ? "" : String(v); return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
    const csv = [["id_local", "codigo", "nombre", "categoria", "precio_costo", "precio_venta", "cantidad", "foto", "estado", "usuario", "fecha"]];
    for (const p of todos) {
      const foto = p.foto ? `fotos/${p.codigo}.${p.foto.type === "image/webp" ? "webp" : "jpg"}` : "";
      csv.push([p.id, p.codigo, p.nombre, p.categoria, p.costo, p.precio, p.cantidad, foto, p.estado, p.usuario, new Date(p.fecha).toLocaleString("es-CO")]);
    }
    zip.file("inventario.csv", "\uFEFF" + csv.map((f) => f.map(esc).join(";")).join("\r\n"));
    descargar(await zip.generateAsync({ type: "blob" }), `inventario_${hoy()}.zip`);
    msg("msgSync", `ZIP con ${filas.length} productos y sus fotos. En MIQUIPOS: Productos → Importar → .zip.`, "o");
  } catch (e) { anotarError("Exportar ZIP: " + e.message); msg("msgSync", "No se pudo exportar: " + e.message, "e"); }
};
function descargar(blob, nombre) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// =============================================================
//  LISTA
// =============================================================
async function pintarLista() {
  const q = $("buscar").value.trim().toLowerCase(), f = $("filtro").value;
  const items = (await dbAll()).sort((a, b) => b.fecha - a.fecha)
    .filter((p) => (!f || p.estado === f) && (!q || p.nombre.toLowerCase().includes(q) || p.codigo.includes(q)));
  $("lista").innerHTML = items.length ? "" : `<p style="color:var(--mu);text-align:center">Sin productos</p>`;
  for (const p of items) {
    const div = document.createElement("div"); div.className = "item";
    div.innerHTML = `<img alt="">
      <div class="t"><b></b><small>${p.codigo} · ${p.cantidad} und · $${(p.precio ?? 0).toLocaleString("es-CO")}</small></div>
      <span class="tag ${p.estado}">${p.estado}</span>`;
    div.querySelector("b").textContent = p.nombre;
    const im = div.querySelector("img"); if (p.foto) im.src = URL.createObjectURL(p.foto); else im.style.visibility = "hidden";
    div.onclick = () => accionItem(p);
    $("lista").appendChild(div);
  }
}
async function accionItem(p) {
  const info = `${p.nombre}\nCódigo: ${p.codigo}\nEstado: ${p.estado}${p.error ? "\nError: " + p.error : ""}\n\n`;
  if (p.estado === "subido") return alert(info + "Ya está en el sistema.");
  const op = prompt(info + "Escribe:\n1 = Editar\n2 = Eliminar", "1");
  if (op === "1") {
    irA("escanear"); // mismo id: al guardar se sobrescribe; si cancela, no se pierde
    actual = { id: p.id, codigo: p.codigo, existeEnSistema: p.existeEnSistema, fotoOriginal: p.foto, foto: p.foto };
    limpiarForm(); $("f-codigo").value = p.codigo; llenarForm(p); $("f-cantidad").value = p.cantidad;
    mostrarFotos(); $("form").classList.remove("hide"); msg("msgScan", "Editando producto. Guarda para volver a la lista.", "i");
    actualizarContadores();
  } else if (op === "2" && confirm("¿Eliminar este producto del celular?")) { await dbDel(p.id); pintarLista(); actualizarContadores(); }
}
$("buscar").oninput = pintarLista; $("filtro").onchange = pintarLista;

async function actualizarContadores() {
  const t = await dbAll(), c = (e) => t.filter((p) => p.estado === e).length;
  $("sPend").textContent = c("pendiente"); $("sOk").textContent = c("subido"); $("sErr").textContent = c("error");
  const pend = c("pendiente") + c("error"); $("navPend").textContent = pend ? `(${pend})` : "";
  const cats = [...new Set(t.map((p) => p.categoria).filter(Boolean))];
  $("cats").innerHTML = cats.map((x) => `<option value="${x.replace(/"/g, "&quot;")}">`).join("");
}

// ---------------- Ajustes ----------------
$("btnGuardarCfg").onclick = () => { leerCfgUI(); msg("msgCfg", "Configuración guardada.", "o"); pintarRed(); };
$("btnLogin").onclick = async () => {
  leerCfgUI();
  if (!cfg.url) return msg("msgCfg", "Escribe la dirección del POS, terminada en /api.", "w");
  msg("msgCfg", "Conectando…");
  try {
    const r = await fetch(cfg.url + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: cfg.user, password: $("c-pass").value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return msg("msgCfg", d.error || "No se pudo iniciar sesión (HTTP " + r.status + ")", "e");
    if (!["admin", "superadmin"].includes(d.user?.role)) msg("msgCfg", "Sesión iniciada, pero este usuario no es administrador: el POS no le dejará ingresar inventario.", "w");
    else msg("msgCfg", "✔ Sesión iniciada.", "o");
    cfg.token = d.token; cfg.nombreUser = d.user?.name || cfg.user; if (!cfg.usuario) cfg.usuario = cfg.nombreUser;
    $("c-pass").value = ""; guardarCfg(); cargarCfgUI(); pintarRed();
  } catch (e) { msg("msgCfg", "No hay conexión con el POS: " + e.message, "e"); }
};
$("btnLogout").onclick = () => { cfg.token = ""; guardarCfg(); pintarSesion(); msg("msgCfg", "Sesión cerrada.", "i"); };
$("btnProbar").onclick = async () => {
  leerCfgUI(); if (!cfg.url) return msg("msgCfg", "Escribe la dirección del POS.", "w");
  msg("msgCfg", "Probando…");
  try {
    const r = await fetch(cfg.url + "/health");
    const d = await r.json().catch(() => ({}));
    msg("msgCfg", d.status === "ok" ? "✔ El POS responde y la base de datos está conectada." : `El POS respondió pero con problema: ${d.detail || r.status}`, d.status === "ok" ? "o" : "w");
  } catch (e) { msg("msgCfg", "No hay conexión con el POS: " + e.message, "e"); }
};
$("btnLimpiar").onclick = async () => {
  const sub = (await dbAll()).filter((p) => p.estado === "subido");
  if (!sub.length) return alert("No hay productos subidos para borrar.");
  if (confirm(`¿Borrar ${sub.length} productos ya subidos de este celular?`)) { for (const p of sub) await dbDel(p.id); actualizarContadores(); alert("Listo."); }
};

// ---------------- Diagnóstico (no interrumpe; se ve en Ajustes) ----------------
const diag = [];
function anotarError(t) {
  if (t == null || t === "" || /^(Uncaught )?null$/i.test(String(t)) || t === "Script error.") return;
  diag.unshift(new Date().toLocaleTimeString("es-CO") + " · " + t); diag.length = Math.min(diag.length, 8);
  const el = $("diag"); if (el) el.textContent = diag.join("\n");
}
addEventListener("error", (e) => anotarError(e.message));
addEventListener("unhandledrejection", (e) => { e.preventDefault(); const r = e.reason; anotarError(r?.message || (r == null ? null : String(r))); });

$("btnIA").onclick = async () => {
  const b = $("btnIA"); b.disabled = true; msg("msgIA", "Descargando… no cierres la app.");
  try {
    bgLib ??= await import(BG_REMOVAL_URL);
    const blanco = lienzo(64, 64); const c = blanco.getContext("2d"); c.fillStyle = "#c33"; c.fillRect(16, 16, 32, 32);
    await bgLib.removeBackground(await aBlob(blanco), { model: "isnet_quint8", output: { format: "image/png" },
      progress: (k, cur, tot) => { if (k.startsWith("fetch")) msg("msgIA", `Descargando IA… ${Math.round(100 * cur / (tot || 1))}%`); } });
    msg("msgIA", "✔ IA lista. Quitar fondo ya funciona sin internet.", "o");
  } catch (e) { msg("msgIA", "No se pudo descargar: " + (e.message || e), "e"); }
  b.disabled = false;
};

// ---------------- Inicio ----------------
await abrirDB(); cargarCfgUI(); actualizarContadores(); pintarRed();
navigator.storage?.persist?.();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
