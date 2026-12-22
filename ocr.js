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

  // ---------- imagem ----------
  async function abrirImagem(blob) {
    try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); }
    catch (e) { return await createImageBitmap(blob); }
  }
  // Tons de cinza + contraste esticado, feito "na mão" (ctx.filter não existe no Safari do iPhone)
  function esticar(cv) {
    const g = cv.getContext("2d");
    const im = g.getImageData(0, 0, cv.width, cv.height), d = im.data, n = d.length / 4;
    const hist = new Uint32Array(256), cz = new Uint8Array(n);
    for (let k = 0, q = 0; k < n; k++, q += 4) {
      const v = (d[q] * 77 + d[q + 1] * 150 + d[q + 2] * 29) >> 8; cz[k] = v; hist[v]++;
    }
    let lo = 0, hi = 255, acc = 0;
    for (; lo < 255; lo++) { acc += hist[lo]; if (acc > n * 0.02) break; }
    acc = 0;
    for (; hi > 0; hi--) { acc += hist[hi]; if (acc > n * 0.02) break; }
    const amp = Math.max(1, hi - lo);
    for (let k = 0, q = 0; k < n; k++, q += 4) {
      let v = ((cz[k] - lo) * 255 / amp) | 0; v = v < 0 ? 0 : v > 255 ? 255 : v;
      d[q] = d[q + 1] = d[q + 2] = v;
    }
    g.putImageData(im, 0, 0);
    return cv;
  }
  // Tons de cinza + "aplaina" a luz: divide cada ponto pela média da vizinhança. Assim reflexo,
  // sombra e fundo de madeira somem e a letra escura fica preta no papel branco.
  // Feito "na mão" porque ctx.filter não existe no Safari do iPhone.
  function aplainar(cv) {
    const W = cv.width, H = cv.height, g = cv.getContext("2d");
    const im = g.getImageData(0, 0, W, H), d = im.data, n = W * H;
    const cz = new Uint8Array(n);
    for (let k = 0, q = 0; k < n; k++, q += 4) cz[k] = (d[q] * 77 + d[q + 1] * 150 + d[q + 2] * 29) >> 8;
    // imagem integral para média em janela (rápido)
    const W1 = W + 1, S = new Float64Array(W1 * (H + 1));
    for (let y = 0; y < H; y++) {
      let lin = 0;
      for (let x = 0; x < W; x++) { lin += cz[y * W + x]; S[(y + 1) * W1 + x + 1] = S[y * W1 + x + 1] + lin; }
    }
    const r = Math.max(12, Math.round(Math.min(W, H) / 25));
    for (let y = 0; y < H; y++) {
      const ya = Math.max(0, y - r), yb = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const xa = Math.max(0, x - r), xb = Math.min(W, x + r + 1);
        const soma = S[yb * W1 + xb] - S[ya * W1 + xb] - S[yb * W1 + xa] + S[ya * W1 + xa];
        const media = soma / ((yb - ya) * (xb - xa));
        let v = (cz[y * W + x] / (media + 1)) * 255;
        v = (v - 110) * 1.9;                   // reforça o contraste
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        const q = (y * W + x) * 4; d[q] = d[q + 1] = d[q + 2] = v;
      }
    }
    g.putImageData(im, 0, 0);
    return cv;
  }
  // Desenha a foto girada. "rec" (opcional) é um recorte, em pixels da foto original já girada;
  // "z" é a escala (1 = tamanho original da foto).
  function desenhar(img, graus, z, rec, modo) {
    const W = img.width, H = img.height, vira = graus % 180 !== 0;
    const RW = vira ? H : W, RH = vira ? W : H;
    const r = rec || { x: 0, y: 0, w: RW, h: RH };
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(r.w * z)); cv.height = Math.max(1, Math.round(r.h * z));
    const g = cv.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
    g.scale(z, z); g.translate(-r.x, -r.y);
    g.translate(RW / 2, RH / 2); g.rotate(graus * Math.PI / 180);
    g.drawImage(img, -W / 2, -H / 2);
    return modo === "aplainar" ? aplainar(cv) : esticar(cv);
  }
  // Palavras que ficam no quadro do número: "NF-e", "N.", "SÉRIE", ou números grandes
  function ancoras(words) {
    const out = [];
    (words || []).forEach(w => {
      const t = (w.text || "").trim();
      if (/^N\s*F|^NF-?e|^N[.,°º:]?$|S[EÉ]R[I1l]E/i.test(t) || t.replace(/\D/g, "").length >= 5) out.push(w.bbox);
    });
    return out.slice(0, 4);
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
  function numeroImpresso(texto) {
    const m = String(texto).match(/\bN\s?[.,°º:o]\s*((?:\d{3}[.,]){1,2}\d{3})(?!\d)/);
    return m ? m[1].replace(/\D/g, "") : null;
  }
  function achou(numeros, numnota) {
    const n = String(Number(numnota)), p9 = n.padStart(9, "0");
    for (const d of numeros) {
      if (d === n || d === p9 || d.endsWith(p9) || (d.length <= 12 && Number(d) === Number(numnota))) return true;
    }
    return false;
  }

  /* Confere uma foto contra uma lista de números de NF.
     Devolve { lido, achados: [numnota...], faltando: [numnota...], texto } */
  async function conferir(blob, numnotas) {
    const alvo = numnotas.filter(Boolean).map(Number);
    if (!alvo.length) return { lido: false, achados: [], faltando: [], texto: "" };
    const w = await iniciar();
    const img = await abrirImagem(blob);
    const achados = new Set();
    let algumTexto = false, melhor = "";
    const impressos = new Set();
    // leu com clareza o número de OUTRA nota: é outro canhoto, não precisa tentar mais
    // (só se diferir em 2+ dígitos de todas as notas: 1 dígito diferente pode ser erro de leitura)
    const dif = (a, b) => { if (a.length !== b.length) return 9; let k = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) k++; return k; };
    const outraNota = () => [...impressos].some(d => alvo.every(n => { const x = d.replace(/^0+/, ""); return dif(x, String(n)) >= 2; }));
    const olhar = texto => {
      texto = texto || "";
      if (texto.replace(/\s/g, "").length > 15) algumTexto = true;
      const imp = numeroImpresso(texto); if (imp) impressos.add(imp);
      const nums = numerosDoTexto(texto);
      alvo.forEach(n => { if (achou(nums, n)) achados.add(n); });
      return achados.size === alvo.length;
    };
    const zFoto = Math.min(1, 2000 / Math.max(img.width, img.height));
    try {
      // tentativas, da mais comum para a mais rara (foto deitada ou em pé; com e sem reflexo)
      const TENT = [[0, "esticar"], [0, "aplainar"], [90, "esticar"], [270, "esticar"],
                    [90, "aplainar"], [270, "aplainar"], [180, "esticar"]];
      for (const [graus, modo] of TENT) {
        await w.setParameters({ tessedit_pageseg_mode: "11" });
        const { data } = await w.recognize(desenhar(img, graus, zFoto, null, modo));
        if ((data.text || "").length > melhor.length) melhor = data.text;
        if (olhar(data.text) || outraNota()) break;
        // Amplia a área do número (o texto do canhoto é pequeno na foto)
        const ac = ancoras(data.words);
        if (!ac.length) continue;
        await w.setParameters({ tessedit_pageseg_mode: "6" });
        let fim = false;
        for (const b of ac) {
          const h = Math.max(8, (b.y1 - b.y0)) / zFoto;          // altura da letra na foto original
          const x0 = b.x0 / zFoto, y0 = b.y0 / zFoto, x1 = b.x1 / zFoto, y1 = b.y1 / zFoto;
          const vira = graus % 180 !== 0, RW = vira ? img.height : img.width, RH = vira ? img.width : img.height;
          const rec = { x: Math.max(0, x0 - 8 * h), y: Math.max(0, y0 - 3 * h) };
          rec.w = Math.min(RW, x1 + 14 * h) - rec.x; rec.h = Math.min(RH, y1 + 4 * h) - rec.y;
          const z = Math.min(4, Math.max(1, 40 / h));             // letra com ~40 px
          const r2 = await w.recognize(desenhar(img, graus, z, rec, "esticar"));
          melhor += "\n" + (r2.data.text || "");
          if (olhar(r2.data.text) || outraNota()) { fim = true; break; }
        }
        if (fim) break;
      }
    } finally {
      await w.setParameters({ tessedit_pageseg_mode: "11" });
      if (img.close) img.close();
    }
    return { lido: algumTexto, achados: [...achados], faltando: alvo.filter(n => !achados.has(n)),
             texto: melhor.replace(/\s+/g, " ").trim().slice(0, 400) };
  }

  window.Canhoto = { conferir, iniciar, _numerosDoTexto: numerosDoTexto, _achou: achou };
})();
