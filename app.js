/* App do motorista - Seu Ninico
   Tudo em JavaScript puro, sem bibliotecas, para funcionar instalado e sem sinal.
   - Dados das rotas ficam guardados no celular (localStorage).
   - Cada baixa entra numa FILA e é enviada assim que houver sinal (fotos ficam no IndexedDB até subir). */
(function () {
  "use strict";
  const C = window.CONFIG;
  const MOTIVOS_PADRAO = ["Erro de carregamento", "Produto avariado", "Recusa do cliente", "Pedido lançado errado", "Falta de pagamento", "Cliente fechado", "Ninguém para receber", "Endereço não encontrado", "Fora do horário de recebimento"];
  const DIAS_JANELA = 14;
  const motivosDev = () => (dados.motivos && dados.motivos.length ? dados.motivos : MOTIVOS_PADRAO);
  const MOTIVOS_PROB = ["Cliente fechado", "Ninguém para receber", "Endereço não encontrado", "Fora do horário de recebimento", "Outro"];

  /* ---------- utilidades ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n, d = 0, m = d) => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: m });
  const reais = n => "R$ " + nf(n, 2);
  const kg = n => nf(n, 0, 1) + " kg";
  const qtdFmt = (q, un) => (String(un || "").toUpperCase() === "KG" ? nf(q, 0, 3) + " kg" : nf(q, 0, 2) + " " + esc(un || ""));
  // Pacotes em 1 unidade do item (1 CX ou 1 kg). CX: pacotes por caixa; kg: pacotes / kg da nota. null = não sabe.
  const pctPorUn = i => {
    const ppc = +i.pacotes_por_caixa;
    if (String(i.unidade || "").toUpperCase() === "CX" && ppc > 0) return ppc;
    return +i.qtd > 0 && +i.qtd_padrao > 0 ? +i.qtd_padrao / +i.qtd : null;
  };
  const emPacotes = (q, i) => { const k = pctPorUn(i); return k ? ` (${nf(q * k, 0, 1)} pct)` : ""; };
  const dataBR = d => { if (!d) return ""; const [a, m, dd] = String(d).slice(0, 10).split("-"); return `${dd}/${m}/${a}`; };
  const horaBR = t => t ? new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
  const agoraISO = () => new Date().toISOString();
  const soDigitos = s => String(s || "").replace(/\D/g, "");
  const ls = {
    get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* cheio */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  let avisoTimer;
  function aviso(msg, ms = 3500) {
    const a = $("#aviso"); a.textContent = msg; a.hidden = false;
    clearTimeout(avisoTimer); avisoTimer = setTimeout(() => { a.hidden = true; }, ms);
  }

  /* ---------- fotos (IndexedDB) ---------- */
  let dbP;
  function idb() {
    if (!dbP) dbP = new Promise((ok, erro) => {
      const r = indexedDB.open("app-motorista", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("fotos");
      r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
    });
    return dbP;
  }
  async function fotoGuardar(chave, blob) {
    const db = await idb();
    return new Promise((ok, erro) => { const t = db.transaction("fotos", "readwrite"); t.objectStore("fotos").put(blob, chave); t.oncomplete = ok; t.onerror = () => erro(t.error); });
  }
  async function fotoLer(chave) {
    const db = await idb();
    return new Promise((ok, erro) => { const r = db.transaction("fotos").objectStore("fotos").get(chave); r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
  }
  async function chavesGuardadas() {
    const db = await idb();
    return new Promise(ok => { const r = db.transaction("fotos").objectStore("fotos").getAllKeys(); r.onsuccess = () => ok(r.result || []); r.onerror = () => ok([]); });
  }
  async function fotoApagar(chave) {
    const db = await idb();
    return new Promise(ok => { const t = db.transaction("fotos", "readwrite"); t.objectStore("fotos").delete(chave); t.oncomplete = ok; t.onerror = ok; });
  }
  // Reduz a foto (máx. 1600 px, JPEG) para gastar menos dados
  async function comprimir(arquivo) {
    try {
      const img = await createImageBitmap(arquivo, { imageOrientation: "from-image" });
      const esc = Math.min(1, 1600 / Math.max(img.width, img.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(img.width * esc); cv.height = Math.round(img.height * esc);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      return await new Promise(ok => cv.toBlob(b => ok(b || arquivo), "image/jpeg", 0.72));
    } catch (e) { return arquivo; }
  }

  /* ---------- sessão e servidor ---------- */
  let sessao = ls.get("sessao", null);
  const online = () => navigator.onLine !== false;

  class ErroRede extends Error { }
  class ErroServidor extends Error { constructor(msg, status) { super(msg); this.status = status; } }

  async function chamar(caminho, { metodo = "GET", corpo, cab = {}, semAuth = false } = {}) {
    if (!semAuth) await garantirToken();
    const h = Object.assign({ apikey: C.SUPABASE_KEY }, cab);
    if (!semAuth && sessao) h.Authorization = "Bearer " + sessao.access_token;
    if (corpo !== undefined && !(corpo instanceof Blob)) { h["Content-Type"] = "application/json"; corpo = JSON.stringify(corpo); }
    let r;
    try { r = await fetch(C.SUPABASE_URL + caminho, { method: metodo, headers: h, body: corpo }); }
    catch (e) { throw new ErroRede("Sem conexão"); }
    const txt = await r.text();
    let json = null; try { json = txt ? JSON.parse(txt) : null; } catch (e) { }
    if (!r.ok) {
      const msg = (json && (json.message || json.msg || json.error_description || json.error)) || ("Erro " + r.status);
      if (r.status >= 500 || r.status === 408 || r.status === 429) throw new ErroRede(msg);
      throw new ErroServidor(msg, r.status);
    }
    return json;
  }

  async function entrar(cpf, senha) {
    const email = soDigitos(cpf) + "@" + C.DOMINIO_LOGIN;
    let s;
    try { s = await chamar("/auth/v1/token?grant_type=password", { metodo: "POST", corpo: { email, password: senha }, semAuth: true }); }
    catch (e) {
      if (e instanceof ErroServidor && e.status === 400) throw new Error("CPF ou senha incorretos.");
      if (e instanceof ErroRede) throw new Error("Sem conexão. Para entrar a primeira vez é preciso ter sinal.");
      throw e;
    }
    guardarSessao(s);
    const m = await chamar("/rest/v1/motoristas?select=cod_parceiro,nome,placa,veiculo");
    if (!m || !m.length) { sair(true); throw new Error("Seu login não está ligado a um motorista ativo. Fale com a logística."); }
    // Se outro motorista usava este celular, limpa os dados dele
    const anterior = ls.get("motorista", null);
    if (anterior && anterior.cod_parceiro !== m[0].cod_parceiro) { ls.del("dados"); ls.del("fila"); }
    ls.set("motorista", m[0]);
  }
  function guardarSessao(s) {
    sessao = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || (Math.floor(Date.now() / 1000) + (s.expires_in || 3600)) };
    ls.set("sessao", sessao);
  }
  let renovando = null;
  async function garantirToken() {
    if (!sessao) throw new ErroServidor("Sessão encerrada", 401);
    if (sessao.expires_at - 90 > Date.now() / 1000) return;
    if (!renovando) renovando = (async () => {
      try {
        const s = await chamar("/auth/v1/token?grant_type=refresh_token", { metodo: "POST", corpo: { refresh_token: sessao.refresh_token }, semAuth: true });
        guardarSessao(s);
      } catch (e) {
        if (e instanceof ErroServidor) { sessao = null; ls.del("sessao"); }
        throw e;
      } finally { renovando = null; }
    })();
    return renovando;
  }
  function sair(manterDados) {
    const s = sessao; sessao = null; ls.del("sessao");
    if (s) fetch(C.SUPABASE_URL + "/auth/v1/logout", { method: "POST", headers: { apikey: C.SUPABASE_KEY, Authorization: "Bearer " + s.access_token } }).catch(() => { });
    if (!manterDados) { ls.del("dados"); }
  }

  /* ---------- dados ---------- */
  // dados = { rotas:[...], entregas:{nunota: {..., itens:[...] , problemas:[...]}}, atualizado_em }
  let dados = ls.get("dados", { rotas: [], entregas: {}, atualizado_em: null });
  let fila = ls.get("fila", []);
  let falhas = ls.get("falhas", []);
  const salvarDados = () => ls.set("dados", dados);
  const salvarFila = () => ls.set("fila", fila);

  async function baixarDados() {
    // rotas de até DIAS_JANELA dias atrás e as futuras (regra do Gui, 18/12)
    const d = new Date(Date.now() - DIAS_JANELA * 864e5);
    const desde = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const rotas = await chamar(`/rest/v1/rotas?select=*&data_inicio=gte.${desde}&order=data_inicio.desc,id.desc`);
    const entregas = {};
    if (rotas.length) {
      const lista = rotas.map(r => '"' + r.id + '"').join(",");
      const es = await chamar(`/rest/v1/entregas?select=*,itens(*)&rota_id=in.(${encodeURIComponent(lista)})&order=seq_sugerida.asc.nullslast,nunota.asc`);
      let ocs = [];
      try { ocs = await chamar(`/rest/v1/ocorrencias?select=nunota,motivo,observacao,ocorrido_em&tipo=eq.nao_entregue&rota_id=in.(${encodeURIComponent(lista)})&order=ocorrido_em.asc`); } catch (e) { if (e instanceof ErroRede) throw e; }
      for (const e of es) {
        e.itens = (e.itens || []).sort((a, b) => a.sequencia - b.sequencia);
        e.problemas = ocs.filter(o => o.nunota === e.nunota);
        entregas[e.nunota] = e;
      }
    }
    let motivos = dados.motivos || null;
    try { const ms = await chamar("/rest/v1/motivos_devolucao?select=motivo&ativo=eq.true&order=ordem.asc"); if (ms && ms.length) motivos = ms.map(m => m.motivo); } catch (e) { if (e instanceof ErroRede) throw e; }
    dados = { rotas, entregas, motivos, atualizado_em: agoraISO() };
    for (const a of fila) aplicar(a); // o que ainda não subiu continua aparecendo como feito
    salvarDados();
    setTimeout(guardarDanfes, 2000);
    if (window.Canhoto && dados.rotas.some(r => !r.concluida_em)) setTimeout(() => window.Canhoto.iniciar().catch(() => { }), 8000);
  }

  /* ---------- fila de envio ---------- */
  function aplicar(a) {
    const p = a.args, q = p.p_quando;
    if (a.fn === "iniciar_rota" || a.fn === "concluir_rota") {
      const r = dados.rotas.find(x => x.id === p.p_rota); if (!r) return;
      if (a.fn === "iniciar_rota") { r.iniciada_em = r.iniciada_em || q; if (p.p_km != null) { r.km_saida = p.p_km; r.foto_km_saida = p.p_foto_km; } }
      else { r.concluida_em = q; r.iniciada_em = r.iniciada_em || q; if (p.p_km != null) { r.km_chegada = p.p_km; r.foto_km_chegada = p.p_foto_km; } }
      return;
    }
    const e = dados.entregas[p.p_nunota]; if (!e) return;
    const r = dados.rotas.find(x => x.id === e.rota_id);
    if (r && !r.iniciada_em) r.iniciada_em = q;
    if (a.fn === "registrar_problema") {
      e.problemas = (e.problemas || []).filter(o => o._fila !== a.id).concat([{ motivo: p.p_motivo, observacao: p.p_observacao, ocorrido_em: q, _fila: a.id }]);
      return;
    }
    e.encerrada_em = q; e.pagamento_recebido = p.p_pagamento_recebido;
    e.pagamento_forma = p.p_pagamento_recebido ? (p.p_pagamento_forma || "recebido") : null;
    if (a.fn === "registrar_entrega") {
      if (e.substitui && dados.entregas[e.substitui] && dados.entregas[e.substitui].situacao === "aguardando_nota") dados.entregas[e.substitui].situacao = "substituida";
      e.situacao = "entregue"; e.canhoto_arquivo = p.p_canhoto; e.foto_adicional = p.p_foto_adicional; e.motivo_devolucao = null; e.peso_entregue_kg = e.peso_kg;
      e.itens.forEach(i => { i.qtd_devolvida = null; });
    } else if (a.fn === "registrar_devolucao") {
      e.situacao = p.p_total ? "devolvida_total" : p.p_refazer_nota ? "aguardando_nota" : "devolvida_parcial";
      e.motivo_devolucao = p.p_motivo; e.canhoto_arquivo = p.p_canhoto; e.foto_ocorrencia = p.p_foto; e.ocorrencia = p.p_observacao;
      let dev = 0;
      e.itens.forEach(i => {
        const x = p.p_total ? i.qtd : ((p.p_itens || []).find(t => t.sequencia === i.sequencia) || {}).qtd_devolvida;
        i.qtd_devolvida = x > 0 ? Math.min(x, i.qtd) : null;
        if (i.qtd_devolvida && i.qtd > 0) dev += (i.peso_kg || 0) * i.qtd_devolvida / i.qtd;
      });
      e.peso_entregue_kg = p.p_total ? 0 : Math.max((e.peso_kg || 0) - dev, 0);
    }
  }
  function enfileirar(fn, args, fotos = []) {
    const a = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), fn, args, fotos, criado: agoraISO() };
    fila.push(a); salvarFila(); aplicar(a); salvarDados();
    enviarFila();
  }
  let enviando = false;
  async function enviarFila() {
    if (enviando || !sessao) { mostrarFaixa(); return; }
    enviando = true; mostrarFaixa();
    let mudou = false;
    try {
      while (fila.length) {
        const a = fila[0];
        for (const f of a.fotos) {
          if (f.enviada) continue;
          const blob = await fotoLer(f.caminho);
          if (blob) {
            await chamar(`/storage/v1/object/${C.BUCKET}/${f.caminho}`, { metodo: "POST", corpo: blob, cab: { "Content-Type": blob.type || "image/jpeg", "x-upsert": "true" } });
          }
          f.enviada = true; salvarFila();
        }
        try { await chamar(`/rest/v1/rpc/${a.fn}`, { metodo: "POST", corpo: a.args }); }
        catch (e) {
          if (e instanceof ErroServidor && e.status !== 401) {
            // o servidor recusou (ex.: rota já concluída): tira da fila e avisa
            falhas.push({ quando: agoraISO(), fn: a.fn, args: a.args, erro: e.message }); ls.set("falhas", falhas);
            aviso("Um registro não foi aceito: " + e.message, 7000);
          } else throw e;
        }
        fila.shift(); salvarFila(); mudou = true;
        const aindaUsadas = new Set(fila.flatMap(x => x.fotos.map(f => f.caminho)));
        for (const f of a.fotos) if (!aindaUsadas.has(f.caminho)) fotoApagar(f.caminho);
      }
      if (mudou) { await baixarDados().catch(() => { }); desenhar(); }
    } catch (e) {
      if (e instanceof ErroServidor && e.status === 401 && !sessao) { desenhar(); }
    } finally { enviando = false; mostrarFaixa(); }
  }
  function mostrarFaixa() {
    const f = $("#faixa");
    if (!sessao && fila.length) { f.hidden = false; f.className = ""; f.textContent = `Entre de novo para enviar ${fila.length} registro(s) guardado(s).`; return; }
    if (fila.length) {
      f.hidden = false; f.className = "";
      f.textContent = online() ? (enviando ? `Enviando ${fila.length} registro(s)…` : `${fila.length} registro(s) aguardando envio. Tentando de novo…`)
        : `Sem sinal. ${fila.length} registro(s) guardado(s) no celular; serão enviados quando o sinal voltar.`;
    } else if (!online()) { f.hidden = false; f.className = ""; f.textContent = "Sem sinal. Você pode continuar trabalhando."; }
    else f.hidden = true;
  }
  window.addEventListener("online", () => { mostrarFaixa(); enviarFila(); });
  window.addEventListener("offline", mostrarFaixa);
  setInterval(() => { if (fila.length) enviarFila(); }, 20000);

  /* ---------- regras ---------- */
  const receberNoAto = e => e.receber_no_ato === true || (e.receber_no_ato == null && /VISTA/i.test(e.tipo_negociacao || ""));
  const docNome = e => e.tipo === "nota" && e.numnota ? `NF ${e.numnota}` : `Pedido ${e.nunota}`;
  // "aguardando_nota" = cliente recusou parte e a logística vai refazer a nota: ainda não encerra
  const encerrada = e => e.situacao && e.situacao !== "pendente" && e.situacao !== "aguardando_nota";
  const entregasDa = id => Object.values(dados.entregas).filter(e => e.rota_id === id);
  function paradas(rotaId) {
    const g = new Map();
    for (const e of entregasDa(rotaId)) {
      const base = e.substitui && dados.entregas[e.substitui] ? dados.entregas[e.substitui] : e; // nota nova fica na parada da antiga
      const k = base.seq_sugerida != null ? String(base.seq_sugerida) : "n" + base.nunota;
      if (!g.has(k)) g.set(k, { id: k, seq: base.seq_sugerida, docs: [] });
      g.get(k).docs.push(e);
    }
    const l = Array.from(g.values());
    l.forEach(p => { p.feita = p.docs.every(encerrada); p.cliente = p.docs[0].cliente; p.e = p.docs[0]; });
    return l.sort((a, b) => (a.feita - b.feita) || ((a.seq ?? 1e9) - (b.seq ?? 1e9)));
  }
  function totais(rotaId) {
    const es = entregasDa(rotaId).filter(e => !e.substitui); // nota nova não duplica a antiga
    const t = { docs: es.length, feitos: 0, kg: 0, kgEnc: 0, kgEnt: 0, valor: 0, receber: 0, receberQtd: 0 };
    for (const e of es) {
      t.kg += +e.peso_kg || 0; t.valor += +e.valor || 0;
      if (receberNoAto(e) && !encerrada(e)) { t.receber += +e.valor || 0; t.receberQtd++; }
      if (encerrada(e)) { t.feitos++; t.kgEnc += +e.peso_kg || 0; t.kgEnt += +e.peso_entregue_kg || 0; }
    }
    return t;
  }
  // "CLIENTE: texto" -> nome do cliente em negrito (o nome vem sempre antes do primeiro ":")
  const roteiroFmt = t => String(t).split(/\r?\n/).map(l => {
    const i = l.indexOf(":");
    return i > 0 ? `<b>${esc(l.slice(0, i))}</b>${esc(l.slice(i))}` : esc(l);
  }).join("\n");
  // Total para mostrar: caixas somadas; o que não é caixa vai em kg
  function qtdResumo(docs) {
    let cx = 0, kgSolto = 0, temCx = false;
    docs.forEach(d => (d.itens || []).forEach(i => {
      if (String(i.unidade || "").toUpperCase() === "CX") { cx += +i.qtd || 0; temCx = true; }
      else kgSolto += String(i.unidade || "").toUpperCase() === "KG" ? (+i.qtd || 0) : (+i.peso_kg || 0);
    }));
    if (!temCx && !kgSolto) return kg(docs.reduce((s, d) => s + (+d.peso_kg || 0), 0));
    return [temCx ? nf(cx, 0, 2) + " CX" : "", kgSolto ? kg(kgSolto) : ""].filter(Boolean).join(" + ");
  }
  function situacaoEtq(e) {
    if (e.situacao === "entregue") return `<span class="etq verde">Entregue ${horaBR(e.encerrada_em)}</span>`;
    if (e.situacao === "devolvida_total") return `<span class="etq lar">Devolução total</span>`;
    if (e.situacao === "devolvida_parcial") return `<span class="etq lar">Devolução parcial</span>`;
    if (e.situacao === "aguardando_nota") return `<span class="etq lar">Aguardando nota nova</span>`;
    if (e.situacao === "substituida") return `<span class="etq cinza">Substituída</span>`;
    if ((e.problemas || []).length) return `<span class="etq lar">Tentativa: ${esc(e.problemas[e.problemas.length - 1].motivo)}</span>`;
    return `<span class="etq cinza">A entregar</span>`;
  }
  function pegarPosicao() {
    return new Promise(ok => {
      if (!navigator.geolocation) return ok({});
      navigator.geolocation.getCurrentPosition(p => ok({ p_lat: p.coords.latitude, p_lng: p.coords.longitude }), () => ok({}), { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 });
    });
  }
  function caminhoFoto(rotaId, nome) {
    const m = ls.get("motorista", {});
    return `${m.cod_parceiro}/${rotaId}/${nome}-${Date.now()}.jpg`;
  }

  /* ---------- PDF da nota (DANFE) ---------- */
  async function baixarDanfe(e) {
    const chave = "danfe:" + e.danfe_arquivo;
    let blob = await fotoLer(chave).catch(() => null);
    if (blob) return blob;
    await garantirToken();
    let r;
    try { r = await fetch(`${C.SUPABASE_URL}/storage/v1/object/notas/${e.danfe_arquivo}`, { headers: { apikey: C.SUPABASE_KEY, Authorization: "Bearer " + sessao.access_token } }); }
    catch (x) { throw new ErroRede("Sem conexão"); }
    if (!r.ok) throw new ErroServidor("PDF não encontrado", r.status);
    blob = await r.blob();
    await fotoGuardar(chave, blob).catch(() => { });
    return blob;
  }
  async function abrirDanfe(e, botao) {
    const txt = botao.textContent; botao.disabled = true; botao.textContent = "Abrindo…";
    try {
      const blob = await baixarDanfe(e);
      const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url; a.target = "_blank"; a.rel = "noopener"; a.download = docNome(e).replace(/\s+/g, "-") + ".pdf";
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (x) { aviso(x instanceof ErroRede ? "Sem sinal e o PDF ainda não foi baixado neste celular." : "Não foi possível abrir o PDF: " + x.message, 5000); }
    finally { botao.disabled = false; botao.textContent = txt; }
  }
  // Baixa os PDFs das rotas abertas para funcionar sem sinal
  let baixandoPdfs = false;
  async function guardarDanfes() {
    if (baixandoPdfs || !sessao || !online()) return;
    baixandoPdfs = true;
    try {
      // tira do celular os PDFs de notas que saíram da janela de dias
      const usados = new Set(Object.values(dados.entregas).filter(e => e.danfe_arquivo).map(e => "danfe:" + e.danfe_arquivo));
      for (const k of await chavesGuardadas()) if (String(k).startsWith("danfe:") && !usados.has(k)) await fotoApagar(k);
      const abertas = new Set(dados.rotas.filter(r => !r.concluida_em).map(r => r.id));
      for (const e of Object.values(dados.entregas)) {
        if (!e.danfe_arquivo || !abertas.has(e.rota_id)) continue;
        try { await baixarDanfe(e); } catch (x) { if (x instanceof ErroRede) break; }
      }
    } finally { baixandoPdfs = false; }
  }

  /* ---------- telas ---------- */
  const tela = () => $("#tela");
  function topo(titulo, voltarPara) {
    $("#titulo").textContent = titulo;
    const v = $("#voltar"); v.hidden = !voltarPara; v.onclick = () => { location.hash = voltarPara; };
    $("#menu").hidden = !sessao;
  }
  function rota() { const h = decodeURIComponent(location.hash.slice(1)); return h.split("/"); }
  let fotosTela = {}; // fotos escolhidas na tela atual: campo -> Blob
  let fotosOrig = {}; // a mesma foto em tamanho original (só para a conferência do canhoto)

  function desenhar() {
    fotosTela = {}; fotosOrig = {};
    mostrarFaixa();
    if (!sessao) return telaEntrar();
    const [nome, a, b, c] = rota();
    window.scrollTo(0, 0);
    if (nome === "rota" && a) return telaRota(a);
    if (nome === "parada" && a) return telaParada(a, b);
    if (/^(entregue|devolucao|problema)$/.test(nome) && a) {
      const r = dados.rotas.find(x => x.id === a);
      if (!r || !r.iniciada_em || r.concluida_em) { aviso(r && !r.iniciada_em ? "Inicie a rota antes de fazer qualquer baixa." : "Rota não disponível."); location.hash = "rota/" + a; return; }
    }
    if (nome === "entregue" && a) return telaEntregue(a, b, c);
    if (nome === "devolucao" && a) return telaDevolucao(a, b, c);
    return telaRotas();
  }
  window.addEventListener("hashchange", desenhar);

  function telaEntrar() {
    topo("Entregas Seu Ninico");
    tela().innerHTML = `
      <svg class="logo" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1F4FB8"/><path d="M10 40V22h26v18M36 28h9l7 7v5H36" fill="none" stroke="#fff" stroke-width="3.5" stroke-linejoin="round"/><circle cx="20" cy="44" r="4.5" fill="#B4460B" stroke="#fff" stroke-width="2"/><circle cx="45" cy="44" r="4.5" fill="#B4460B" stroke="#fff" stroke-width="2"/></svg>
      <h1 class="centro">Entrar</h1>
      <p class="sub centro">Use o CPF e a senha que a logística passou para você.</p>
      <form id="f-entrar" class="cartao">
        <label class="campo" for="cpf">CPF</label>
        <input id="cpf" type="tel" inputmode="numeric" autocomplete="username" placeholder="000.000.000-00" maxlength="14" required>
        <label class="campo" for="senha">Senha</label>
        <input id="senha" type="password" autocomplete="current-password" required>
        <p id="erro-entrar" class="erro" hidden></p>
        <button class="btn" type="submit" id="b-entrar">Entrar</button>
      </form>
      <p class="sub centro">Esqueceu a senha? Fale com a logística da Seu Ninico.</p>`;
    const cpf = $("#cpf");
    cpf.value = ls.get("ultimo_cpf", "");
    cpf.addEventListener("input", () => {
      const d = soDigitos(cpf.value).slice(0, 11);
      cpf.value = d.replace(/^(\d{3})(\d)/, "$1.$2").replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3").replace(/\.(\d{3})(\d{1,2})$/, ".$1-$2");
    });
    $("#f-entrar").addEventListener("submit", async ev => {
      ev.preventDefault();
      const err = $("#erro-entrar"); err.hidden = true;
      if (soDigitos(cpf.value).length !== 11) { err.textContent = "Digite os 11 números do CPF."; err.hidden = false; return; }
      const b = $("#b-entrar"); b.disabled = true; b.textContent = "Entrando…";
      try {
        await entrar(cpf.value, $("#senha").value);
        ls.set("ultimo_cpf", cpf.value);
        await baixarDados().catch(() => { });
        location.hash = "rotas"; desenhar(); enviarFila();
      } catch (e) { err.textContent = e.message; err.hidden = false; b.disabled = false; b.textContent = "Entrar"; }
    });
  }

  let pedidoInstalar = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); pedidoInstalar = e; });

  function telaRotas() {
    const m = ls.get("motorista", {});
    topo("Minhas rotas");
    const rs = dados.rotas.slice().sort((a, b) => (!!a.concluida_em - !!b.concluida_em) || String(b.data_inicio).localeCompare(String(a.data_inicio)));
    const card = r => {
      const t = totais(r.id);
      const est = r.concluida_em ? `<span class="etq verde">Concluída</span>` : r.iniciada_em ? `<span class="etq">Em rota</span>` : `<span class="etq cinza">Não iniciada</span>`;
      return `<a class="cartao" href="#rota/${encodeURIComponent(r.id)}">
        <div class="linha"><b>Rota ${esc(r.ordemcarga)}</b>${est}</div>
        <p class="sub">${dataBR(r.data_inicio)} · ${esc(r.regiao || "Sem região")}</p>
        <div class="barra"><i style="width:${t.docs ? Math.round(100 * t.feitos / t.docs) : 0}%"></i></div>
        <div class="linha sub"><span>${t.feitos} de ${t.docs} entregas</span><span class="num">${kg(t.kg)}</span></div>
      </a>`;
    };
    tela().innerHTML = `
      <p class="sub">Olá, ${esc(m.nome || "motorista")}</p>
      ${rs.length ? rs.map(card).join("") : `<div class="cartao"><p>Nenhuma rota para você agora.</p><p class="sub">As rotas aparecem aqui quando a ordem de carga é montada no sistema.</p></div>`}
      <p class="sub">${dados.atualizado_em ? "Atualizado às " + horaBR(dados.atualizado_em) : ""}</p>
      ${pedidoInstalar ? `<button class="btn sec" id="b-instalar">Instalar o app no celular</button>` : ""}
      ${falhas.length ? `<details class="cartao"><summary>${falhas.length} registro(s) recusado(s) pelo sistema</summary>${falhas.map(f => `<p class="sub">${horaBR(f.quando)} · ${esc(f.fn)}: ${esc(f.erro)}</p>`).join("")}<button class="btn claro" id="b-limpar-falhas">Limpar lista</button></details>` : ""}
      <button class="btn claro" id="b-sair">Sair</button>`;
    $("#b-instalar") && ($("#b-instalar").onclick = async () => { pedidoInstalar.prompt(); pedidoInstalar = null; });
    $("#b-limpar-falhas") && ($("#b-limpar-falhas").onclick = () => { falhas = []; ls.set("falhas", falhas); desenhar(); });
    $("#b-sair").onclick = () => {
      if (fila.length && !confirm(`Há ${fila.length} registro(s) ainda não enviados. Eles ficam guardados e serão enviados quando você entrar de novo. Sair mesmo?`)) return;
      sair(true); location.hash = ""; desenhar();
    };
  }

  function telaRota(id) {
    const r = dados.rotas.find(x => x.id === id);
    if (!r) { location.hash = "rotas"; return; }
    topo("Rota " + r.ordemcarga, "rotas");
    const t = totais(id), ps = paradas(id);
    const pend = ps.filter(p => !p.feita), feitas = ps.filter(p => p.feita);
    const pc = t.docs ? Math.round(100 * t.feitos / t.docs) : 0;
    const linhaParada = p => {
      const valor = p.docs.reduce((s, e) => s + (+e.valor || 0), 0);
      const rec = p.docs.filter(receberNoAto).filter(e => !encerrada(e));
      return `<a class="cartao ${p.feita ? "feito" : ""}" href="#parada/${encodeURIComponent(id)}/${encodeURIComponent(p.id)}">
        <div class="linha"><b>${p.seq != null ? esc(p.seq) + ". " : ""}${esc(p.cliente)}</b><span class="num">${qtdResumo(p.docs)}</span></div>
        <p class="sub">${esc([p.e.bairro, p.e.cidade].filter(Boolean).join(" · "))}</p>
        <div class="linha"><span class="sub">${p.docs.length} doc. · ${reais(valor)}</span>${p.docs.length === 1 ? situacaoEtq(p.docs[0]) : (p.feita ? `<span class="etq verde">Encerrada</span>` : `<span class="etq cinza">${p.docs.filter(encerrada).length}/${p.docs.length} encerrados</span>`)}</div>
        ${rec.length ? `<div class="receber">Receber ${reais(rec.reduce((s, e) => s + (+e.valor || 0), 0))} no ato</div>` : ""}
      </a>`;
    };
    let acao = "";
    if (r.concluida_em) acao = `<div class="cartao"><b>Rota concluída às ${horaBR(r.concluida_em)}</b><p class="sub">Entregue ${kg(t.kgEnt)} de ${kg(t.kg)} programados.${r.km_saida != null && r.km_chegada != null ? ` Rodou ${nf(r.km_chegada - r.km_saida, 0, 1)} km.` : ""}</p></div>`;
    else if (!r.iniciada_em) acao = `<div class="cartao"><label class="campo" for="km">KM do veículo na saída (opcional)</label>
        <input id="km" type="number" inputmode="decimal" placeholder="Ex.: 85230">
        <div id="bloco-odo" hidden><label class="campo">Foto do odômetro (obrigatória com o KM)</label>
        ${campoFoto("f-odometro", "Toque para fotografar o odômetro")}</div>
        <p id="erro" class="erro" hidden></p>
        <button class="btn" id="b-iniciar">Iniciar rota</button>
        <p class="sub">Inicie a rota antes de fazer qualquer baixa.</p></div>`;
    else if (!pend.length) acao = `<div class="cartao"><b>Todas as entregas foram encerradas.</b>
        ${r.km_saida != null ? `<label class="campo" for="km">KM do veículo na chegada (obrigatório)</label>
        <p class="sub">Saída: ${nf(r.km_saida, 0, 1)} km</p>
        <input id="km" type="number" inputmode="decimal">
        <label class="campo">Foto do odômetro na chegada (obrigatória)</label>
        ${campoFoto("f-odometro", "Toque para fotografar o odômetro")}` : ""}
        <p id="erro" class="erro" hidden></p>
        <button class="btn verde" id="b-concluir">Concluir rota</button></div>`;
    tela().innerHTML = `
      <p class="sub">${dataBR(r.data_inicio)} · ${esc(r.regiao || "Sem região")}${r.iniciada_em ? " · saiu " + horaBR(r.iniciada_em) : ""}</p>
      <div class="resumo dois"><div><b>${t.feitos}/${t.docs}</b><span>entregas</span></div><div><b>${nf(t.kg, 0)}</b><span>kg na carga</span></div></div>
      <div class="barra"><i style="width:${pc}%"></i></div>
      ${t.receberQtd ? `<div class="receber">${t.receberQtd} entrega(s) à vista ainda a receber: ${reais(t.receber)}</div>` : ""}
      ${r.roteiro ? `<h2>Observações da rota</h2><div class="obs">${roteiroFmt(r.roteiro)}</div>` : ""}
      ${acao}
      ${pend.length ? `<h2>A fazer (${pend.length})</h2>${pend.map(linhaParada).join("")}` : ""}
      ${feitas.length ? `<h2>Encerradas (${feitas.length})</h2>${feitas.map(linhaParada).join("")}` : ""}`;
    const km = () => { const v = $("#km") && $("#km").value; return v ? Number(String(v).replace(",", ".")) : null; };
    if ($("#b-iniciar")) {
      ligarFoto("f-odometro");
      $("#km").addEventListener("input", () => { $("#bloco-odo").hidden = !$("#km").value; });
      $("#b-iniciar").onclick = async () => {
        const err = $("#erro"); err.hidden = true;
        const k = km();
        if (k != null && !(k > 0)) { err.textContent = "KM inválido."; err.hidden = false; return; }
        if (k != null && !fotosTela["f-odometro"]) { err.textContent = "Tire a foto do odômetro para registrar o KM."; err.hidden = false; return; }
        $("#b-iniciar").disabled = true;
        const fotos = [];
        if (k != null) fotos.push(await guardarFoto(id, "f-odometro", "odometro-saida"));
        enfileirar("iniciar_rota", { p_rota: id, p_km: k, p_foto_km: fotos[0] ? fotos[0].caminho : null, p_quando: agoraISO() }, fotos);
        aviso("Rota iniciada. Boa viagem!"); desenhar();
      };
    }
    if ($("#b-concluir")) {
      ligarFoto("f-odometro");
      $("#b-concluir").onclick = async () => {
        const err = $("#erro"), falha = m => { err.textContent = m; err.hidden = false; };
        err.hidden = true;
        const fotos = [];
        let k = null;
        if (r.km_saida != null) {
          k = km();
          if (k == null) return falha("Informe o KM de chegada.");
          if (k < r.km_saida) return falha(`O KM de chegada não pode ser menor que o de saída (${nf(r.km_saida, 0, 1)}).`);
          if (!fotosTela["f-odometro"]) return falha("Tire a foto do odômetro na chegada.");
          $("#b-concluir").disabled = true;
          fotos.push(await guardarFoto(id, "f-odometro", "odometro-chegada"));
        }
        enfileirar("concluir_rota", { p_rota: id, p_km: k, p_foto_km: fotos[0] ? fotos[0].caminho : null, p_quando: agoraISO() }, fotos);
        aviso("Rota concluída. Obrigado!"); desenhar();
      };
    }
  }

  function acharParada(rotaId, pid) { return paradas(rotaId).find(p => p.id === pid); }

  function telaParada(rotaId, pid) {
    const r = dados.rotas.find(x => x.id === rotaId), p = r && acharParada(rotaId, pid);
    if (!p) { location.hash = "rota/" + rotaId; return; }
    topo(p.cliente, "rota/" + rotaId);
    const e0 = p.e, fone = soDigitos(e0.telefone);
    const destino = encodeURIComponent(e0.endereco || [e0.cidade, e0.uf].join(" "));
    const bloqueada = !!r.concluida_em || !r.iniciada_em;
    const doc = e => {
      const rec = receberNoAto(e);
      const corrigir = (encerrada(e) || e.situacao === "aguardando_nota") && e.situacao !== "substituida" && !bloqueada;
      return `<div class="cartao">
        <div class="linha"><b>${docNome(e)}</b>${situacaoEtq(e)}</div>
        ${e.substitui && dados.entregas[e.substitui] ? `<p class="sub"><b>Nota nova</b>, no lugar da ${docNome(dados.entregas[e.substitui])}. O cliente assina o canhoto desta.</p>` : ""}
        ${e.situacao === "aguardando_nota" ? `<div class="receber">A logística vai cancelar esta nota e emitir outra sem os itens recusados. A nota nova aparece nesta parada em até 10 minutos: toque em ↻ no alto para atualizar.</div>` : ""}
        ${e.situacao === "substituida" && e.substituida_por && dados.entregas[e.substituida_por] ? `<p class="sub">Substituída pela ${docNome(dados.entregas[e.substituida_por])}.</p>` : ""}
        <p class="sub">Nº único ${esc(e.nunota)} · ${qtdResumo([e])}${e.volumes ? " · " + nf(e.volumes) + " vol." : ""}</p>
        <div class="linha"><span>Valor da nota</span><span class="num">${reais(e.valor)}</span></div>
        ${e.tipo_negociacao ? `<p class="sub">Pagamento: ${esc(e.tipo_negociacao)}</p>` : ""}
        ${rec && !encerrada(e) ? `<div class="receber">À VISTA: receber ${reais(e.valor)} do cliente na entrega</div>` : ""}
        ${rec && encerrada(e) ? `<p class="sub">${e.pagamento_forma === "comprovante_grupo" ? "Comprovante de pagamento enviado no grupo ✓" : e.pagamento_recebido ? "Valor recebido ✓" : "Valor NÃO recebido"}</p>` : ""}
        ${e.observacao ? `<div class="obs">${esc(e.observacao)}</div>` : ""}
        ${e.danfe_arquivo ? `<button class="btn sec b-pdf" data-nunota="${e.nunota}">Ver nota (PDF)</button>` : ""}
        ${e.motivo_devolucao ? `<p><b>Motivo:</b> ${esc(e.motivo_devolucao)}</p>` : ""}
        <ul class="itens">${e.itens.map(i => `<li><b>${qtdFmt(i.qtd, i.unidade)}</b><span>${esc(i.produto)}${i.qtd_devolvida ? ` <span class="etq lar">devolvido ${qtdFmt(i.qtd_devolvida, i.unidade)}${emPacotes(i.qtd_devolvida, i)}</span>` : ""}</span></li>`).join("")}</ul>
        ${!encerrada(e) && e.situacao !== "aguardando_nota" && !bloqueada ? `<div class="dupla">
            <a class="btn verde" href="#entregue/${encodeURIComponent(rotaId)}/${encodeURIComponent(pid)}/${e.nunota}">Entregue</a>
            <a class="btn lar" href="#devolucao/${encodeURIComponent(rotaId)}/${encodeURIComponent(pid)}/${e.nunota}">Devolução</a></div>` : ""}
        ${corrigir ? `<details><summary class="sub">Corrigir esta baixa</summary><div class="dupla">
            <a class="btn sec" href="#entregue/${encodeURIComponent(rotaId)}/${encodeURIComponent(pid)}/${e.nunota}">Entregue</a>
            <a class="btn sec" href="#devolucao/${encodeURIComponent(rotaId)}/${encodeURIComponent(pid)}/${e.nunota}">Devolução</a></div></details>` : ""}
      </div>`;
    };
    tela().innerHTML = `
      <h1>${esc(p.cliente)}</h1>
      <p>${esc(e0.endereco)}</p>
      <div class="dupla">
        <a class="btn sec" href="https://www.google.com/maps/dir/?api=1&destination=${destino}" target="_blank" rel="noopener">Navegar</a>
        ${fone ? `<a class="btn sec" href="tel:${fone}">Ligar ${esc(e0.telefone)}</a>` : `<span></span>`}
      </div>
      ${(e0.problemas || []).length ? `<div class="obs">Tentativas anteriores: ${e0.problemas.map(o => esc(horaBR(o.ocorrido_em) + " " + o.motivo)).join("; ")}</div>` : ""}
      ${!r.iniciada_em ? `<div class="receber">Inicie a rota antes de fazer qualquer baixa.</div><a class="btn" href="#rota/${encodeURIComponent(rotaId)}">Ir para o início da rota</a>` : ""}
      <h2>${p.docs.length} entrega(s) nesta parada</h2>
      ${p.docs.map(doc).join("")}
      `;
    $$(".b-pdf").forEach(b => b.onclick = () => abrirDanfe(dados.entregas[b.dataset.nunota], b));
  }

  // campo de foto reutilizável
  function campoFoto(id, rotulo) {
    return `<label class="foto" id="lf-${id}"><span>${rotulo}</span><input type="file" accept="image/*" capture="environment" id="${id}"></label>`;
  }
  function ligarFoto(id, aoMudar) {
    const inp = $("#" + id); if (!inp) return;
    inp.addEventListener("change", async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      const blob = await comprimir(f);
      fotosTela[id] = blob; fotosOrig[id] = f;
      const l = $("#lf-" + id);
      const url = URL.createObjectURL(blob);
      l.querySelector("span").innerHTML = `<img src="${url}" alt="Foto tirada">Tirar outra foto`;
      if (aoMudar) aoMudar(f);
    });
  }

  /* Conferência do número da NF no canhoto (leitura no próprio celular, ocr.js) */
  function conferidor(elId, docsFn) {
    let rodada = 0;
    const res = {}; // nunota -> confere | nao_confere | nao_lido
    async function rodar(blob) {
      const el = $("#" + elId); if (!el || !blob) return;
      const docs = docsFn().filter(d => d.tipo === "nota" && d.numnota);
      docs.forEach(d => { delete res[d.nunota]; });
      if (!docs.length || !window.Canhoto) { el.textContent = ""; return; }
      const minha = ++rodada;
      el.className = "sub"; el.textContent = "Conferindo o número da NF na foto…";
      let r;
      try { r = await window.Canhoto.conferir(blob, docs.map(d => d.numnota)); }
      catch (x) { r = null; }
      if (minha !== rodada) return;
      if (!r) {
        docs.forEach(d => { res[d.nunota] = "nao_lido"; });
        el.className = "sub"; el.textContent = "Conferência do número indisponível agora (precisa ter aberto o app com sinal uma vez). Pode confirmar.";
        return;
      }
      docs.forEach(d => { res[d.nunota] = r.achados.includes(Number(d.numnota)) ? "confere" : (r.lido ? "nao_confere" : "nao_lido"); });
      const falta = docs.filter(d => res[d.nunota] !== "confere");
      if (!falta.length) { el.className = "ok-txt"; el.textContent = "✓ Número conferido na foto: " + docs.map(docNome).join(", "); }
      else if (!r.lido) { el.className = "aviso-txt"; el.textContent = "Não consegui ler a foto. Se ela estiver nítida, pode confirmar; senão, tire outra mais de perto."; }
      else { el.className = "aviso-txt"; el.innerHTML = "⚠ Não achei o número " + esc(falta.map(docNome).join(", ")) + " nesta foto. Confira se é o canhoto certo. Se for, tire outra foto mais de perto, com o número da nota bem nítido, ou confirme assim mesmo." + (r.texto ? `<details class="lido"><summary>O que o celular leu</summary>${esc(r.texto)}</details>` : ""); }
    }
    return { rodar, res, ocupado: () => false };
  }
  async function guardarFoto(rotaId, campo, nome) {
    const caminho = caminhoFoto(rotaId, nome);
    await fotoGuardar(caminho, fotosTela[campo]);
    return { caminho, enviada: false };
  }
  function opcoes(nome, lista, tipo = "radio") {
    return lista.map((m, i) => `<label class="opcao"><input type="${tipo}" name="${nome}" value="${esc(m)}" id="${nome}-${i}"><span>${esc(m)}</span></label>`).join("");
  }
  function marcarOpcoes() {
    $$(".opcao input").forEach(i => i.addEventListener("change", () => $$(".opcao").forEach(l => l.classList.toggle("marcada", l.querySelector("input").checked))));
  }

  function telaEntregue(rotaId, pid, nunota) {
    const p = acharParada(rotaId, pid), e = dados.entregas[nunota];
    if (!p || !e) { location.hash = "rota/" + rotaId; return; }
    topo("Entregue · " + docNome(e), `parada/${rotaId}/${pid}`);
    const outros = p.docs.filter(x => x.nunota !== e.nunota && !encerrada(x));
    const recs = [e].concat(outros).filter(receberNoAto);
    tela().innerHTML = `
      <h1>${docNome(e)}</h1><p class="sub">${esc(e.cliente)} · ${reais(e.valor)}</p>
      <h2>Foto do canhoto assinado</h2>
      ${campoFoto("f-canhoto", "Toque para fotografar o canhoto")}
      <p id="conf-canhoto" class="sub"></p>
      <h2>Foto adicional <span class="sub">(opcional)</span></h2>
      ${campoFoto("f-extra", "Toque para tirar outra foto")}
      ${outros.length ? `<h2>Mesmo canhoto vale para:</h2><p class="sub">Marque só se o mesmo canhoto cobre estas entregas.</p>${outros.map(o => `<label class="opcao"><input type="checkbox" class="outro" value="${o.nunota}"><span>${docNome(o)} · ${reais(o.valor)}</span></label>`).join("")}` : ""}
      ${recs.length ? `<div class="receber">À VISTA: receber ${reais(recs.reduce((s, d) => s + (+d.valor || 0), 0))} de ${recs.map(docNome).join(", ")}</div>
        <label class="opcao"><input type="radio" name="pgto" value="recebido"><span>Recebi o valor do cliente</span></label>
        <label class="opcao"><input type="radio" name="pgto" value="comprovante_grupo"><span>Comprovante de pagamento enviado no grupo</span></label>` : ""}
      <p id="erro" class="erro" hidden></p>
      <button class="btn verde" id="b-ok">Confirmar entrega</button>`;
    const docsSel = () => [e].concat($$(".outro:checked").map(c => dados.entregas[c.value]));
    const conf = conferidor("conf-canhoto", docsSel);
    ligarFoto("f-canhoto", conf.rodar); ligarFoto("f-extra"); marcarOpcoes();
    $$(".outro").forEach(c => c.addEventListener("change", () => conf.rodar(fotosOrig["f-canhoto"] || fotosTela["f-canhoto"])));
    $("#b-ok").onclick = async () => {
      const err = $("#erro"); err.hidden = true;
      if (!fotosTela["f-canhoto"]) { err.textContent = "Tire a foto do canhoto para confirmar."; err.hidden = false; return; }
      const docs = [e].concat($$(".outro:checked").map(c => dados.entregas[c.value]));
      const rec = ($("input[name=pgto]:checked") || {}).value || null; // recebido | comprovante_grupo
      const naoConfere = docs.filter(d => conf.res[d.nunota] === "nao_confere");
      if (naoConfere.length && !confirm(`O número ${naoConfere.map(docNome).join(", ")} não apareceu na foto do canhoto. Confirmar a entrega assim mesmo?`)) return;
      if (docs.some(receberNoAto) && !rec && !confirm("Você NÃO marcou que recebeu o valor nem que o comprovante foi enviado no grupo. Se o cliente não pagou, o certo é registrar Devolução por falta de pagamento. Confirmar a entrega assim mesmo?")) return;
      $("#b-ok").disabled = true;
      const foto = await guardarFoto(rotaId, "f-canhoto", (docs.length > 1 ? "parada" : e.nunota) + "-canhoto");
      const extra = fotosTela["f-extra"] ? await guardarFoto(rotaId, "f-extra", e.nunota + "-adicional") : null;
      const pos = await pegarPosicao(), q = agoraISO();
      docs.forEach((d, i) => enfileirar("registrar_entrega", Object.assign({
        p_nunota: d.nunota, p_canhoto: foto.caminho, p_canhoto_leitura: conf.res[d.nunota] || null, p_foto_adicional: d.nunota === e.nunota && extra ? extra.caminho : null,
        p_pagamento_recebido: receberNoAto(d) ? !!rec : null, p_pagamento_forma: receberNoAto(d) ? rec : null, p_quando: q
      }, pos), i === 0 ? [foto].concat(extra ? [extra] : []) : []));
      aviso(docs.length > 1 ? `${docs.length} entregas registradas.` : "Entrega registrada.");
      voltarDepois(rotaId, pid);
    };
  }
  function voltarDepois(rotaId, pid) {
    const p = acharParada(rotaId, pid);
    location.hash = p && !p.feita ? `parada/${rotaId}/${pid}` : `rota/${rotaId}`;
  }

  function telaDevolucao(rotaId, pid, nunota) {
    const e = dados.entregas[nunota];
    if (!e) { location.hash = "rota/" + rotaId; return; }
    topo("Devolução · " + docNome(e), `parada/${rotaId}/${pid}`);
    tela().innerHTML = `
      <h1>Devolução</h1><p class="sub">${docNome(e)} · ${esc(e.cliente)} · ${reais(e.valor)}</p>
      <h2>O que voltou?</h2>
      <label class="opcao"><input type="radio" name="tipo" value="total" id="t-total"><span><b>Devolução total</b><br><span class="sub">Toda a mercadoria volta</span></span></label>
      <label class="opcao"><input type="radio" name="tipo" value="parcial" id="t-parcial"><span><b>Devolução parcial</b><br><span class="sub">Cliente ficou com parte</span></span></label>
      <div id="itens-dev" hidden><h2>Quanto voltou de cada item?</h2><div class="cartao">
        ${e.itens.map(i => {
          const k = pctPorUn(i), cx = String(i.unidade || "").toUpperCase() === "CX", unNome = cx ? "Caixas" : "Kg";
          return `<div class="item-dev" data-seq="${i.sequencia}">
          <label class="nome" for="q-${i.sequencia}">${esc(i.produto)}<br><span class="sub">Saiu: ${qtdFmt(i.qtd, i.unidade)}${emPacotes(i.qtd, i)}</span></label>
          ${k ? `<div class="seg"><label><input type="radio" name="un-${i.sequencia}" value="base" checked><span>${unNome}</span></label><label><input type="radio" name="un-${i.sequencia}" value="pct"><span>Pacotes</span></label></div>` : `<div class="seg"><span class="sub">${unNome}</span></div>`}
          <input type="number" inputmode="decimal" min="0" step="any" id="q-${i.sequencia}" placeholder="0">
          <div class="conv sub" id="cv-${i.sequencia}"></div></div>`;
        }).join("")}
      </div></div>
      ${!e.substitui && e.tipo === "nota" ? `<div id="bloco-refazer" hidden><label class="opcao"><input type="checkbox" id="refazer"><span><b>Logística vai refazer a nota</b><br><span class="sub">A nota é cancelada e sai outra sem os itens recusados. O cliente assina o canhoto da nota nova.</span></span></label></div>` : ""}
      <h2>Motivo</h2>
      ${opcoes("motivo", motivosDev())}
      <h2>Foto <span class="sub">(opcional: mercadoria avariada, local fechado etc.)</span></h2>
      ${campoFoto("f-merc", "Toque para tirar a foto")}
      <h2 id="tit-canhoto">Foto do canhoto</h2>
      ${campoFoto("f-canhoto", "Toque para fotografar o canhoto")}
      <p id="conf-canhoto" class="sub"></p>
      ${receberNoAto(e) ? `<div id="bloco-rec" hidden><div class="receber">À VISTA: receba o valor do que ficou com o cliente</div>
        <label class="opcao"><input type="radio" name="pgto" value="recebido"><span>Recebi o valor do cliente</span></label>
        <label class="opcao"><input type="radio" name="pgto" value="comprovante_grupo"><span>Comprovante de pagamento enviado no grupo</span></label></div>` : ""}
      <label class="campo" for="obs">Observação (opcional)</label>
      <textarea id="obs" placeholder="Conte o que aconteceu"></textarea>
      <p id="erro" class="erro" hidden></p>
      <button class="btn lar" id="b-ok">Confirmar devolução</button>`;
    const conf = conferidor("conf-canhoto", () => [e]);
    ligarFoto("f-merc"); ligarFoto("f-canhoto", conf.rodar); marcarOpcoes();
    // quantidade digitada -> unidade do item (CX ou kg), convertendo de pacotes se for o caso
    function lerDev(i) {
      const v = Number(String(($("#q-" + i.sequencia) || {}).value || "").replace(",", ".")) || 0;
      const pct = (($(`input[name="un-${i.sequencia}"]:checked`) || {}).value) === "pct";
      const k = pctPorUn(i);
      return { v, pct, base: pct && k ? v / k : v };
    }
    function mostrarConv(i) {
      const el = $("#cv-" + i.sequencia); if (!el) return;
      const { v, pct, base } = lerDev(i), k = pctPorUn(i), cx = String(i.unidade || "").toUpperCase() === "CX";
      if (!(v > 0)) { el.textContent = ""; return; }
      const kgDev = +i.qtd > 0 ? (+i.peso_kg || 0) * base / +i.qtd : 0;
      const partes = [];
      if (pct) partes.push(cx ? nf(base, 0, 2) + " CX" : nf(base, 0, 3) + " kg");
      else if (k) partes.push(nf(base * k, 0, 1) + " pacotes");
      if (cx) partes.push(nf(kgDev, 0, 1) + " kg");
      el.textContent = partes.length ? "= " + partes.join(" · ") : "";
      el.classList.toggle("erro", base > +i.qtd + 1e-6 || (pct && !Number.isInteger(v)));
    }
    e.itens.forEach(i => {
      $("#q-" + i.sequencia).addEventListener("input", () => mostrarConv(i));
      $$(`input[name="un-${i.sequencia}"]`).forEach(x => x.addEventListener("change", () => {
        // troca a unidade mantendo a mesma quantidade física
        const inp = $("#q-" + i.sequencia), v = Number(String(inp.value).replace(",", ".")) || 0, k = pctPorUn(i);
        if (v > 0 && k) inp.value = String(x.value === "pct" ? Math.round(v * k * 100) / 100 : Math.round(v / k * 1000) / 1000);
        mostrarConv(i);
      }));
    });
    const tipo = () => ($("input[name=tipo]:checked") || {}).value;
    $$("input[name=tipo]").forEach(i => i.addEventListener("change", () => {
      $("#itens-dev").hidden = tipo() !== "parcial";
      $("#bloco-refazer") && ($("#bloco-refazer").hidden = tipo() !== "parcial");
      ajustarCanhoto();
    }));
    const refazer = () => tipo() === "parcial" && !!($("#refazer") && $("#refazer").checked);
    function ajustarCanhoto() {
      const r = refazer();
      $("#bloco-rec") && ($("#bloco-rec").hidden = tipo() !== "parcial" || r);
      $("#lf-f-canhoto").hidden = r; $("#conf-canhoto").hidden = r;
      $("#tit-canhoto").innerHTML = r ? "Canhoto: será o da nota nova" : tipo() === "parcial" ? "Foto do canhoto <span class=\"sub\">(obrigatória)</span>" : "Foto do canhoto <span class=\"sub\">(se o cliente assinou)</span>";
    }
    $("#refazer") && $("#refazer").addEventListener("change", ajustarCanhoto);
    $("#b-ok").onclick = async () => {
      const err = $("#erro"), falha = m => { err.textContent = m; err.hidden = false; };
      err.hidden = true;
      const t = tipo(), motivo = ($("input[name=motivo]:checked") || {}).value;
      if (!t) return falha("Escolha se a devolução é total ou parcial.");
      if (!motivo) return falha("Escolha o motivo da devolução.");
      let itens = [];
      if (t === "parcial") {
        const lidos = e.itens.map(i => Object.assign({ i }, lerDev(i)));
        const ruim = lidos.find(x => x.pct && x.v > 0 && !Number.isInteger(x.v));
        if (ruim) return falha(`Em pacotes, use número inteiro (${ruim.i.produto}).`);
        if (lidos.some(x => x.base < 0 || x.base > +x.i.qtd + 1e-6)) return falha("A quantidade devolvida não pode ser maior que a que saiu.");
        itens = lidos.filter(x => x.base > 0).map(x => ({ sequencia: x.i.sequencia, qtd_devolvida: Math.min(+x.i.qtd, Math.round(x.base * 1e6) / 1e6) }));
        if (!itens.length) return falha("Informe quanto voltou de pelo menos um item.");
        if (!refazer() && !fotosTela["f-canhoto"]) return falha("Na devolução parcial, tire a foto do canhoto.");
      }
      if (!refazer() && fotosTela["f-canhoto"] && conf.res[e.nunota] === "nao_confere" &&
          !confirm(`O número ${docNome(e)} não apareceu na foto do canhoto. Confirmar assim mesmo?`)) return;
      const pgtoDev = receberNoAto(e) && t === "parcial" && !refazer();
      const formaDev = ($("input[name=pgto]:checked") || {}).value || null;
      $("#b-ok").disabled = true;
      const fotos = [];
      let canhoto = null, merc = null;
      if (fotosTela["f-canhoto"] && !refazer()) { const f = await guardarFoto(rotaId, "f-canhoto", e.nunota + "-canhoto"); fotos.push(f); canhoto = f.caminho; }
      if (fotosTela["f-merc"]) { const f = await guardarFoto(rotaId, "f-merc", e.nunota + "-devolucao"); fotos.push(f); merc = f.caminho; }
      const pos = await pegarPosicao();
      enfileirar("registrar_devolucao", Object.assign({
        p_nunota: e.nunota, p_total: t === "total", p_motivo: motivo, p_itens: itens, p_foto: merc, p_canhoto: canhoto,
        p_observacao: $("#obs").value.trim() || null,
        p_pagamento_recebido: pgtoDev ? !!formaDev : null, p_pagamento_forma: pgtoDev ? formaDev : null,
        p_quando: agoraISO(), p_refazer_nota: refazer(),
        p_canhoto_leitura: canhoto ? (conf.res[e.nunota] || null) : null
      }, pos), fotos);
      aviso(refazer() ? "Registrado. Aguarde a nota nova nesta parada." : "Devolução registrada.");
      voltarDepois(rotaId, pid);
    };
  }

  function telaProblema(rotaId, pid) {
    const p = acharParada(rotaId, pid);
    if (!p) { location.hash = "rota/" + rotaId; return; }
    topo("Não consegui entregar", `parada/${rotaId}/${pid}`);
    tela().innerHTML = `
      <h1>Não consegui entregar</h1><p class="sub">${esc(p.cliente)}</p>
      <h2>O que aconteceu?</h2>
      ${opcoes("motivo", MOTIVOS_PROB)}
      <label class="campo" for="obs">Observação</label>
      <textarea id="obs" placeholder="Ex.: portão fechado, liguei e ninguém atendeu"></textarea>
      <h2>Foto (opcional)</h2>
      ${campoFoto("f-local", "Toque para fotografar o local")}
      <div class="obs">A parada continua na sua lista para tentar de novo depois. Se for voltar com a mercadoria para a Seu Ninico, registre <b>Devolução total</b> em cada entrega.</div>
      <p id="erro" class="erro" hidden></p>
      <button class="btn" id="b-ok">Registrar tentativa</button>`;
    ligarFoto("f-local"); marcarOpcoes();
    $("#b-ok").onclick = async () => {
      const motivo = ($("input[name=motivo]:checked") || {}).value, obs = $("#obs").value.trim();
      const err = $("#erro");
      if (!motivo) { err.textContent = "Escolha o que aconteceu."; err.hidden = false; return; }
      if (motivo === "Outro" && !obs) { err.textContent = "Escreva na observação o que aconteceu."; err.hidden = false; return; }
      $("#b-ok").disabled = true;
      let foto = null;
      if (fotosTela["f-local"]) foto = await guardarFoto(rotaId, "f-local", "parada-tentativa");
      const pos = await pegarPosicao(), q = agoraISO();
      p.docs.filter(d => !encerrada(d)).forEach((d, i) => enfileirar("registrar_problema", Object.assign({
        p_nunota: d.nunota, p_motivo: motivo, p_observacao: obs || null, p_foto: foto ? foto.caminho : null, p_quando: q
      }, pos), i === 0 && foto ? [foto] : []));
      aviso("Tentativa registrada. A parada continua na lista.");
      location.hash = "rota/" + rotaId;
    };
  }

  /* ---------- início ---------- */
  $("#menu").onclick = async () => {
    if (!online()) { aviso("Sem sinal agora. Os dados guardados continuam valendo."); return; }
    aviso("Atualizando…", 1500);
    try { await enviarFila(); await baixarDados(); desenhar(); aviso("Rotas atualizadas."); }
    catch (e) { aviso(e instanceof ErroRede ? "Sem conexão com o servidor." : e.message); if (!sessao) desenhar(); }
  };
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => { });

  desenhar();
  if (sessao && online()) {
    baixarDados().then(desenhar).catch(e => { if (!sessao) desenhar(); });
    enviarFila();
  }
  // atualiza a lista a cada 5 minutos se o app estiver aberto
  setInterval(() => { if (sessao && online() && !fila.length && !document.hidden) baixarDados().then(() => { if (!/entregue|devolucao|problema/.test(location.hash)) desenhar(); }).catch(() => { }); }, 300000);
})();
