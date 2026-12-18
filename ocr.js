/* Conferência do canhoto: lê o número da NF impresso no canhoto ("NF-e Nº 000.284.402")
   no próprio celular (tesseract.js, arquivos em ocr/). Não precisa de internet depois que
   os arquivos foram baixados uma vez. Nunca bloqueia a baixa: só avisa. */
(function () {
  "use strict";
  let carregando = null, worker = null;

  function carregarScript(src) {
    return new Promise((ok, erro) => {
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => erro(new Error("não carregou " + src));
      document.head.appendChild(s);
    });
  }
  async function iniciar() {
    if (worker) return worker;
    if (!carregando) carregando = (async () => {
      if (!window.Tesseract) await carregarScript("ocr/tesseract.min.js");
      const base = new URL("ocr/", location.href).href;
      const w = await window.Tesseract.createWorker("eng", 1, {
        workerPath: base + "worker.min.js", corePath: base, langPath: base, gzip: true
      });
      await w.setParameters({ tessedit_pageseg_mode: "11" }); // texto esparso: acha o número no canto
      worker = w;
      return w;
    })().catch(e => { carregando = null; throw e; });
    return carregando;
  }

  // Desenha a foto (girada) em tons de cinza, no máximo 2000 px
  async function preparar(blob, graus) {
    const img = await createImageBitmap(blob);
    const esc = Math.min(1, 2000 / Math.max(img.width, img.height));
    const w = Math.round(img.width * esc), h = Math.round(img.height * esc);
    const cv = document.createElement("canvas");
    const vira = graus % 180 !== 0;
    cv.width = vira ? h : w; cv.height = vira ? w : h;
    const g = cv.getContext("2d");
    g.filter = "grayscale(1) contrast(1.4)";
    g.translate(cv.width / 2, cv.height / 2);
    g.rotate(graus * Math.PI / 180);
    g.drawImage(img, -w / 2, -h / 2, w, h);
    return cv;
  }

  // Números (só dígitos) que aparecem no texto. A leitura pode trocar o ponto do "284.401" por
  // vírgula, hífen, espaço etc., e trocar dígitos por letras parecidas (O->0, l->1, S->5, B->8...).
  const LETRA_DIGITO = { O: "0", o: "0", D: "0", Q: "0", I: "1", l: "1", "|": "1", i: "1", Z: "2", z: "2",
    A: "4", S: "5", s: "5", G: "6", b: "6", T: "7", B: "8", g: "9", q: "9" };
  const SEP = ".,·'’`´\\-–:;_ ";
  function numerosDoTexto(texto) {
    const ehDig = c => /\d/.test(c || "");
    const lado = (s, i, dir) => { // há dígito desse lado (pulando separadores)?
      for (let k = i + dir, n = 0; k >= 0 && k < s.length && n < 3; k += dir, n++) {
        if (ehDig(s[k])) return true;
        if (!SEP.includes(s[k])) return false;
      }
      return false;
    };
    // O/o/I/l/| basta ter dígito de um lado; as outras letras precisam de dígito dos dois lados
    const viz = (s, i) => /[OoIl|]/.test(s[i]) ? (lado(s, i, -1) || lado(s, i, 1)) : (lado(s, i, -1) && lado(s, i, 1));
    let t = String(texto);
    for (let volta = 0; volta < 2; volta++) // 2 voltas: "4O1" e "2844O1" com letras seguidas
      t = t.replace(/[ODQIl|iZzASsGbTBgq]/g, (c, i, s) => viz(s, i) ? LETRA_DIGITO[c] : c);
    const set = new Set();
    const re = new RegExp("\\d(?:[\\d" + SEP.replace(/[\\\]\-]/g, "\\$&") + "]*\\d)?", "g");
    (t.match(re) || []).forEach(x => {
      const d = x.replace(/\D/g, "");
      if (d.length >= 4) set.add(d);
      x.split(/\s+/).forEach(y => { const z = y.replace(/\D/g, ""); if (z.length >= 4) set.add(z); });
    });
    return set;
  }
  function achou(numeros, numnota) {
    const n = String(Number(numnota)), p9 = n.padStart(9, "0");
    for (const d of numeros) {
      if (d === n || d === p9 || d.endsWith(p9) || (d.length <= 12 && Number(d) === Number(numnota))) return true;
    }
    return false;
  }

  /* Confere uma foto contra uma lista de números de NF.
     Devolve { lido: true|false, achados: [numnota...], faltando: [numnota...] } */
  async function conferir(blob, numnotas) {
    const alvo = numnotas.filter(Boolean).map(Number);
    if (!alvo.length) return { lido: false, achados: [], faltando: [] };
    const w = await iniciar();
    const achados = new Set();
    let algumTexto = false;
    for (const graus of [0, 90, 270, 180]) {
      const { data } = await w.recognize(await preparar(blob, graus));
      if ((data.text || "").replace(/\s/g, "").length > 15) algumTexto = true;
      const nums = numerosDoTexto(data.text || "");
      alvo.forEach(n => { if (achou(nums, n)) achados.add(n); });
      if (achados.size === alvo.length) break;
    }
    return { lido: algumTexto, achados: [...achados], faltando: alvo.filter(n => !achados.has(n)) };
  }

  window.Canhoto = { conferir, iniciar, _numerosDoTexto: numerosDoTexto, _achou: achou };
})();
