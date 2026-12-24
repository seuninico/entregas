/* Painel da logística - Seu Ninico
   JavaScript puro, sem bibliotecas. Lê os dados do Supabase com o login do gestor
   (as regras do banco só liberam tudo para quem está na tabela "gestores"). */
(function () {
  "use strict";
  const C = window.CONFIG;
  const FUSO = "America/Sao_Paulo";
  const MIN_PARADA = 40;            // rota parada: minutos sem encerrar entrega na mesma cidade
  const CIDADE_SAIDA = "CONTAGEM";  // toda rota sai da Seu Ninico, em Contagem
  const ATUALIZAR_MS = 60000;
  const VERSAO = "202612241530";
  // avisa quando há versão nova do painel publicada (o navegador guarda os arquivos por até 10 min)
  async function checarVersao() {
    try {
      const r = await fetch("versao.json?t=" + Date.now(), { cache: "no-store" });
      const j = await r.json();
      if (j.v && j.v !== VERSAO && !$("#nova-versao")) {
        const d = document.createElement("div"); d.id = "nova-versao"; d.className = "nova-versao";
        d.innerHTML = 'Há uma versão nova do painel. <button type="button" class="btn">Atualizar agora</button>';
        d.querySelector("button").onclick = () => location.reload();
        document.body.appendChild(d);
      }
    } catch (e) { }
  }
  setInterval(checarVersao, 5 * 60000); setTimeout(checarVersao, 5000);

  /* ---------- utilidades ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n, d = 0, m = d) => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: m });
  const reais = n => n == null ? "R$ —" : "R$ " + nf(n, 2);
  const kgFmt = n => Number(n || 0) >= 1000 ? nf(n / 1000, 1, 1) + " t" : nf(n, 0) + " kg";
  const pct = (a, b) => b ? nf(100 * a / b, 0, 1) + "%" : "—";
  const dataBR = d => { if (!d) return ""; const [a, m, dd] = String(d).slice(0, 10).split("-"); return `${dd}/${m}/${a.slice(2)}`; };
  const horaBR = t => t ? new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO }) : "";
  const diaHora = t => t ? new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: FUSO }) : "";
  const isoSP = d => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const hoje = () => isoSP(new Date());
  const diasAtras = n => isoSP(new Date(Date.now() - n * 864e5));
  const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
  const soDigitos = s => String(s || "").replace(/\D/g, "");
  const minutos = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + " min" : Math.floor(m / 60) + "h" + String(m % 60).padStart(2, "0"); };
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  let avisoT;
  function aviso(msg, ms = 4000) { const a = $("#aviso"); a.textContent = msg; a.hidden = false; clearTimeout(avisoT); avisoT = setTimeout(() => { a.hidden = true; }, ms); }

  /* ---------- servidor ---------- */
  let sessao = ls.get("painel_sessao", null);
  class ErroApi extends Error { constructor(m, s) { super(m); this.status = s; } }

  async function chamar(caminho, { metodo = "GET", corpo, cab = {}, semAuth = false, bruto = false } = {}) {
    if (!semAuth) await garantirToken();
    const h = Object.assign({ apikey: C.SUPABASE_KEY }, cab);
    if (!semAuth) h.Authorization = "Bearer " + sessao.access_token;
    if (corpo !== undefined) { h["Content-Type"] = "application/json"; corpo = JSON.stringify(corpo); }
    let r;
    try { r = await fetch(C.SUPABASE_URL + caminho, { method: metodo, headers: h, body: corpo }); }
    catch (e) { throw new ErroApi("Sem conexão com o servidor.", 0); }
    if (bruto) return r;
    const txt = await r.text();
    let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { }
    if (!r.ok) {
      const msg = (j && (j.message || j.msg || j.error_description || j.error)) || ("Erro " + r.status);
      if (r.status === 401 && !semAuth) { sair(); }
      throw new ErroApi(msg, r.status);
    }
    return j;
  }
  // busca todas as linhas, em páginas de 1000
  async function todos(caminho) {
    const out = [];
    for (let de = 0; ; de += 1000) {
      const r = await chamar(caminho, { bruto: true, cab: { "Range-Unit": "items", Range: `${de}-${de + 999}` } });
      const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { }
      if (!r.ok) throw new ErroApi((j && j.message) || "Erro " + r.status, r.status);
      out.push(...j);
      if (j.length < 1000) break;
    }
    return out;
  }
  const rpc = (nome, args) => chamar("/rest/v1/rpc/" + nome, { metodo: "POST", corpo: args || {} });

  function guardarSessao(s) {
    sessao = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || (Math.floor(Date.now() / 1000) + (s.expires_in || 3600)), email: (s.user && s.user.email) || (sessao && sessao.email), perfil: sessao && sessao.perfil, nome: sessao && sessao.nome, uid: sessao && sessao.uid };
    ls.set("painel_sessao", sessao);
  }
  let renovando = null;
  async function garantirToken() {
    if (!sessao) throw new ErroApi("Sessão encerrada", 401);
    if (sessao.expires_at - 90 > Date.now() / 1000) return;
    if (!renovando) renovando = (async () => {
      try { guardarSessao(await chamar("/auth/v1/token?grant_type=refresh_token", { metodo: "POST", corpo: { refresh_token: sessao.refresh_token }, semAuth: true })); }
      catch (e) { if (e.status) sair(); throw e; }
      finally { renovando = null; }
    })();
    return renovando;
  }
  async function entrar(email, senha) {
    let s;
    const login = email.includes("@") ? email.trim().toLowerCase() : soDigitos(email) + "@painel.seuninico.app";
    try { s = await chamar("/auth/v1/token?grant_type=password", { metodo: "POST", corpo: { email: login, password: senha }, semAuth: true }); }
    catch (e) { throw new Error(e.status === 400 ? "CPF ou senha incorretos." : e.message); }
    guardarSessao(s);
    const ok = await rpc("sou_gestor");
    if (ok !== true) { sair(); throw new Error("Este login não tem acesso ao painel (ou está inativo). Fale com um administrador."); }
    await carregarPerfil();
  }
  function sair() {
    const s = sessao; sessao = null; ls.del("painel_sessao"); cache = {}; clearTimeout(vigiaT); $("#popup-alertas").hidden = true;
    if (s) fetch(C.SUPABASE_URL + "/auth/v1/logout", { method: "POST", headers: { apikey: C.SUPABASE_KEY, Authorization: "Bearer " + s.access_token } }).catch(() => { });
    mostrarLogin();
  }

  // link temporário para ver foto ou PDF guardado
  const linksCache = {};
  async function linkArquivo(bucket, caminho) {
    const k = bucket + "/" + caminho, c = linksCache[k];
    if (c && c.ate > Date.now()) return c.url;
    const url = await linkArquivoNovo(bucket, caminho);
    linksCache[k] = { url, ate: Date.now() + 50 * 60000 };
    return url;
  }
  async function linkArquivoNovo(bucket, caminho) {
    const j = await chamar(`/storage/v1/object/sign/${bucket}/${caminho.split("/").map(encodeURIComponent).join("/")}`, { metodo: "POST", corpo: { expiresIn: 3600 } });
    const u = j.signedURL || j.signedUrl;
    return C.SUPABASE_URL + "/storage/v1" + (u.startsWith("/") ? u : "/" + u);
  }
  async function verArquivo(bucket, caminho, pdf) {
    try {
      const url = await linkArquivo(bucket, caminho);
      if (pdf) { window.open(url, "_blank", "noopener"); return; }
      $("#foto-img").src = url; $("#foto-abrir").href = url; $("#foto").hidden = false;
    } catch (e) { aviso("Não foi possível abrir o arquivo: " + e.message); }
  }

  /* ---------- dados ---------- */
  let cache = {};
  const CAMPOS_ENT = "nunota,rota_id,numnota,tipo,situacao,cliente,cidade,seq_sugerida,seq_realizada,encerrada_em,motivo_devolucao,canhoto_leitura,receber_no_ato,pagamento_recebido,peso_kg,peso_entregue_kg,substitui,valor";
  async function rotasDesde(desde, ate) {
    let q = `/rest/v1/rotas_resumo?select=*&data_inicio=gte.${desde}`;
    if (ate) q += `&data_inicio=lte.${ate}`;
    return todos(q + "&order=data_inicio.desc,ordemcarga.desc");
  }
  async function entregasDesde(desde, ate) {
    let q = `/rest/v1/entregas?select=${CAMPOS_ENT},rotas!inner(data_inicio)&rotas.data_inicio=gte.${desde}`;
    if (ate) q += `&rotas.data_inicio=lte.${ate}`;
    return todos(q + "&order=nunota.asc");
  }
  async function ocorrenciasDesde(desdeISO) {
    return todos(`/rest/v1/ocorrencias?select=id,rota_id,nunota,tipo,motivo,observacao,foto,ocorrido_em&ocorrido_em=gte.${desdeISO}&order=ocorrido_em.desc`);
  }
  async function motoristas() { return todos("/rest/v1/motoristas?select=*&order=nome.asc"); }

  function estadoRota(r) {
    if (r.concluida_em) return { t: "Concluída", c: "c-verde", k: "concluida" };
    if (r.iniciada_em) return { t: "Em rota", c: "c-azul", k: "em_rota" };
    return { t: "A sair", c: "c-cinza", k: "a_sair" };
  }
  const SIT = {
    pendente: ["Em aberto", "c-cinza"], entregue: ["Canhoto", "c-azul"], devolvida_total: ["Devolução total", "c-laranja"],
    devolvida_parcial: ["Devolução parcial", "c-laranja"], aguardando_nota: ["Aguardando nota nova", "c-laranja"], substituida: ["Substituída", "c-cinza"]
  };
  const chipSit = s => { const x = SIT[s] || [s || "—", "c-cinza"]; return `<span class="chip ${x[1]}">${esc(x[0])}</span>`; };
  const ehDevolucao = s => s === "devolvida_total" || s === "devolvida_parcial";
  // quantidade com unidade (CX ou kg) e o equivalente em pacotes, igual ao app do motorista
  const pctPorUn = i => {
    const ppc = +i.pacotes_por_caixa;
    if (String(i.unidade || "").toUpperCase() === "CX" && ppc > 0) return ppc;
    return +i.qtd > 0 && +i.qtd_padrao > 0 ? +i.qtd_padrao / +i.qtd : null;
  };
  const qtdUn = (q, i, semPct) => {
    const un = String(i.unidade || "").toUpperCase();
    const base = un === "KG" ? nf(q, 0, 3) + " kg" : nf(q, 0, 2) + (un ? " " + esc(un) : "");
    const k = semPct ? null : pctPorUn(i);
    return base + (k ? ` <span class="pequeno muted">(${nf(q * k, 0, 1)} pct)</span>` : "");
  };
  const nomeItem = i => (i.codprod != null && i.codprod !== "" ? i.codprod + " - " : "") + (i.produto || "");
  const docNome = e => e.numnota ? "NF " + e.numnota : "Pedido " + e.nunota;

  // rota parada: >40 min sem encerrar entrega, só quando a próxima é na mesma cidade
  function paradaDaRota(r, ents) {
    if (!r.iniciada_em || r.concluida_em) return null;
    const enc = ents.filter(e => e.encerrada_em).sort((a, b) => new Date(a.encerrada_em) - new Date(b.encerrada_em));
    const pend = ents.filter(e => e.situacao === "pendente").sort((a, b) => (a.seq_sugerida || 999) - (b.seq_sugerida || 999));
    if (!pend.length) return null;
    const ult = enc[enc.length - 1];
    const desde = ult ? new Date(ult.encerrada_em) : new Date(r.iniciada_em);
    const cidadeAtual = ult ? norm(ult.cidade) : CIDADE_SAIDA;
    const prox = pend[0];
    const ms = Date.now() - desde.getTime();
    if (norm(prox.cidade) !== cidadeAtual || ms < MIN_PARADA * 60000) return null;
    return { ms, desde, prox };
  }

  const TIPOS_ALERTA = { devolucao: "Devolução", aguardando_nota: "Aguardando nota nova", canhoto: "NF não confere no canhoto", pagamento: "Pagamento à vista não recebido", tentativa: "Tentativa sem entrega", parada: "Rota parada" };
  function montarAlertas(rotas, ents, ocs) {
    const porId = Object.fromEntries(rotas.map(r => [r.id, r]));
    const lista = [];
    const ref = r => r ? `OC ${r.ordemcarga} · ${esc(r.motorista || "")}` : "";
    const novo = (tipo, id, r, extra) => lista.push(Object.assign({ tipo, id: tipo + ":" + id, rota: r.id, oc: r.ordemcarga, motorista: r.motorista || "", forte: true }, extra));
    for (const e of ents) {
      const r = porId[e.rota_id]; if (!r) continue;
      const base = `${docNome(e)} · ${ref(r)} · ${esc(e.cliente || "")}`;
      const comum = { quando: e.encerrada_em, nunota: e.nunota, doc: docNome(e), cliente: e.cliente || "", txt: base };
      if (ehDevolucao(e.situacao)) novo("devolucao", e.nunota, r, Object.assign({}, comum, { tit: (e.situacao === "devolvida_total" ? "Devolução total" : "Devolução parcial") + (e.motivo_devolucao ? " · " + esc(e.motivo_devolucao) : ""), detalhe: (e.situacao === "devolvida_total" ? "Total" : "Parcial") + (e.motivo_devolucao ? " · " + e.motivo_devolucao : "") }));
      if (e.situacao === "aguardando_nota") novo("aguardando_nota", e.nunota, r, Object.assign({}, comum, { tit: "Aguardando nota nova", detalhe: "Logística vai refazer a nota" }));
      if (e.canhoto_leitura === "nao_confere") novo("canhoto", e.nunota, r, Object.assign({}, comum, { tit: "Nº da nota no canhoto não confere", detalhe: "Conferir a foto do canhoto" }));
      if (e.receber_no_ato && e.pagamento_recebido === false) novo("pagamento", e.nunota, r, Object.assign({}, comum, { tit: "Pagamento à vista não recebido", txt: base + " · " + reais(e.valor), detalhe: reais(e.valor) }));
    }
    const entPorNunota = Object.fromEntries(ents.map(e => [e.nunota, e]));
    for (const o of ocs) {
      const r = porId[o.rota_id]; if (!r || o.tipo !== "nao_entregue") continue;
      const eo = entPorNunota[o.nunota];
      novo("tentativa", o.id, r, { quando: o.ocorrido_em, nunota: o.nunota, doc: eo ? docNome(eo) : "", cliente: eo ? eo.cliente || "" : "", forte: false, tit: "Tentativa sem entrega" + (o.motivo ? " · " + esc(o.motivo) : ""), txt: `${ref(r)}${o.observacao ? " · " + esc(o.observacao) : ""}`, detalhe: [o.motivo, o.observacao].filter(Boolean).join(" · ") });
    }
    const entsPorRota = agrupar(ents, e => e.rota_id);
    for (const r of rotas) {
      if (r.concluida_em || !r.iniciada_em) continue;
      const p = paradaDaRota(r, entsPorRota[r.id] || []);
      if (p) novo("parada", r.id + ":" + p.desde.getTime(), r, { quando: p.desde.toISOString(), agora: true, nunota: p.prox.nunota, doc: docNome(p.prox), cliente: p.prox.cliente || "", tit: "Rota parada há " + minutos(p.ms), txt: `${ref(r)} · próxima entrega na mesma cidade (${esc(p.prox.cidade || "")})`, detalhe: `Sem entrega desde ${horaBR(p.desde)}; próxima em ${p.prox.cidade || ""}` });
    }
    return lista.sort((a, b) => new Date(b.quando || 0) - new Date(a.quando || 0));
  }
  function agrupar(lista, f) { const o = {}; for (const x of lista) { const k = f(x); (o[k] = o[k] || []).push(x); } return o; }
  const linkAlerta = a => `#/rota/${encodeURIComponent(a.rota)}${a.nunota ? "/entrega/" + a.nunota : ""}`;
  const htmlAlerta = a => `<a class="alerta${a.forte ? "" : " leve"}" href="${linkAlerta(a)}"><b>${a.tit}<span>${a.agora ? "desde " + horaBR(a.quando) : horaBR(a.quando)}</span></b><div>${a.txt}</div></a>`;

  /* ---------- alertas novos: pop-up em qualquer tela ---------- */
  const DIAS_VIGIA = 7;
  let vigiaT = null, popupLista = [];
  async function carregarAlertas(desde) {
    const [rotas, ents, ocs] = await Promise.all([rotasDesde(desde), entregasDesde(desde), ocorrenciasDesde(new Date(desde + "T00:00:00-03:00").toISOString())]);
    return montarAlertas(rotas, ents, ocs);
  }
  // contador do menu = alertas (sem rota parada) que ainda não foram vistos na tela de alertas
  let ultimosAlertas = [];
  const CHAVE_LIDOS = "painel_alertas_lidos";
  function contarNaoLidos() {
    const contam = ultimosAlertas.filter(a => a.tipo !== "parada");
    let lidos = ls.get(CHAVE_LIDOS, null);
    if (!Array.isArray(lidos)) { lidos = contam.map(a => a.id); ls.set(CHAVE_LIDOS, lidos); } // 1ª vez neste computador
    const ja = new Set(lidos);
    marcarMenu(contam.filter(a => !ja.has(a.id)).length);
  }
  function marcarTodosLidos(lista) {
    const lidos = ls.get(CHAVE_LIDOS, []) || [];
    ls.set(CHAVE_LIDOS, [...new Set(lidos.concat(lista.filter(a => a.tipo !== "parada").map(a => a.id)))].slice(-3000));
    marcarMenu(0);
  }
  const deHoje = a => a.agora || (a.quando && isoSP(new Date(a.quando)) === hoje());
  function marcarMenu(n) {
    const b = $("#menu-alertas-n"); if (!b) return;
    b.textContent = n; b.hidden = !n;
  }
  async function vigiar() {
    clearTimeout(vigiaT);
    if (!sessao) return;
    try {
      const alertas = await carregarAlertas(diasAtras(DIAS_VIGIA));
      const chave = "painel_alertas_vistos";
      let vistos = ls.get(chave, null);
      const ids = alertas.map(a => a.id);
      if (!Array.isArray(vistos)) vistos = ids; // 1ª vez neste computador: não abre os antigos
      else {
        const ja = new Set(vistos);
        const novos = alertas.filter(a => !ja.has(a.id) && a.tipo !== "parada");
        if (novos.length) mostrarPopup(novos);
        vistos = [...new Set(vistos.concat(ids))];
      }
      ls.set(chave, vistos.slice(-3000));
      ultimosAlertas = alertas;
      contarNaoLidos();
    } catch (e) { }
    if (sessao) vigiaT = setTimeout(vigiar, ATUALIZAR_MS);
  }
  function mostrarPopup(novos) {
    const box = $("#popup-alertas");
    const ids = new Set(novos.map(a => a.id));
    popupLista = novos.concat(box.hidden ? [] : popupLista.filter(a => !ids.has(a.id))).slice(0, 30);
    const n = popupLista.length;
    box.innerHTML = `<div class="popup-cab"><b>${n === 1 ? "Novo alerta" : n + " alertas novos"}</b><button type="button" class="popup-x" id="popup-fechar" aria-label="Fechar">×</button></div>
      <div class="popup-lista alertas">${popupLista.map(htmlAlerta).join("")}</div>
      <div class="popup-pe"><a href="#/alertas" class="btn2">Ver todos os alertas</a><button type="button" class="btn" id="popup-ok">Ok, visto</button></div>`;
    box.hidden = false;
    const fechar = () => { box.hidden = true; popupLista = []; document.title = TITULO; };
    $("#popup-fechar").onclick = fechar; $("#popup-ok").onclick = fechar;
    $$("a", box).forEach(a => a.addEventListener("click", fechar));
    document.title = `(${n}) ${n === 1 ? "Novo alerta" : "Alertas novos"} · ${TITULO}`;
    try { const ctx = new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.25); } catch (e) { }
  }
  const TITULO = document.title;

  /* ---------- tela: alertas ---------- */
  let filtroAlertas = { periodo: "7", tipo: "", motorista: "" };
  async function telaAlertas(el) {
    if (!silencioso) el.innerHTML = carregando("Alertas");
    const dias = { hoje: 0, "7": 7, "30": 30 }[filtroAlertas.periodo] ?? 0;
    const todosAl = await carregarAlertas(diasAtras(Math.max(dias, DIAS_VIGIA)));
    marcarTodosLidos(todosAl.concat(ultimosAlertas));
    let lista = todosAl;
    lista = filtroAlertas.periodo === "hoje" ? lista.filter(deHoje) : lista.filter(a => a.agora || !a.quando || isoSP(new Date(a.quando)) >= diasAtras(dias));
    const mots = [...new Set(lista.map(a => a.motorista).filter(Boolean))].sort();
    const porTipo = agrupar(lista, a => a.tipo);
    if (filtroAlertas.tipo) lista = lista.filter(a => a.tipo === filtroAlertas.tipo);
    if (filtroAlertas.motorista) lista = lista.filter(a => a.motorista === filtroAlertas.motorista);
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Alertas</div><h1>Alertas</h1><p class="sub">Tudo o que fugiu do normal nas rotas · atualiza sozinho a cada minuto</p></div></div>
      <form class="cartao pad filtros" id="f-alertas">
        <label>Período<select name="periodo">${opcoes([["hoje", "Hoje"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"]], filtroAlertas.periodo)}</select></label>
        <label>Tipo<select name="tipo">${opcoes([["", "Todos"], ...Object.entries(TIPOS_ALERTA)], filtroAlertas.tipo)}</select></label>
        <label>Motorista<select name="motorista">${opcoes([["", "Todos"], ...mots.map(m => [m, m])], filtroAlertas.motorista)}</select></label>
      </form>
      <div class="kpis">${Object.entries(TIPOS_ALERTA).map(([k, t]) => kpi(t, `<span class="${(porTipo[k] || []).length ? "laranja" : ""}">${(porTipo[k] || []).length}</span>`)).join("")}</div>
      <div class="cartao">${lista.length ? `<div class="rolagem"><table class="t" style="min-width:980px"><thead><tr><th>Quando</th><th>Alerta</th><th>OC</th><th>Motorista</th><th>Documento</th><th>Cliente</th><th>Detalhe</th></tr></thead><tbody>
        ${lista.map(a => `<tr class="clicavel" data-ir="${esc(linkAlerta(a))}"><td>${a.agora ? "desde " + horaBR(a.quando) : diaHora(a.quando)}</td><td><span class="chip ${a.forte ? "c-laranja" : "c-cinza"}">${esc(TIPOS_ALERTA[a.tipo] || a.tipo)}</span></td><td><a class="oc" href="#/rota/${encodeURIComponent(a.rota)}">${a.oc}</a></td><td>${esc(a.motorista)}</td><td>${esc(a.doc || "—")}</td><td>${esc(a.cliente || "—")}</td><td>${esc(a.detalhe || "")}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="vazio">Nenhum alerta com esses filtros.</div>`}</div>
      <div class="cartao pad pequeno muted" style="margin-top:16px;display:flex;flex-direction:column;gap:4px"><b style="color:#14181F">Quando um alerta é gerado</b>
        <div>Devolução total ou parcial; nota aguardando ser refeita; nº da nota lido no canhoto diferente da nota; pagamento à vista não recebido; tentativa de entrega sem sucesso.</div>
        <div>Rota parada: mais de ${MIN_PARADA} min sem entrega quando a próxima é na mesma cidade. Mudar a ordem das entregas não gera alerta; fica gravado na rota.</div>
        <div>Alerta novo abre um aviso em qualquer tela do painel.</div></div>`;
    $$("#f-alertas select").forEach(s => s.onchange = () => { filtroAlertas = Object.fromEntries(new FormData($("#f-alertas")).entries()); rotear(true); });
    $$("tr[data-ir]", el).forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = tr.dataset.ir; });
  }
  /* ---------- painel lateral da entrega ---------- */
  let gaveta = null; // { rota, nunota, lista, ocsPor }
  function abrirGaveta(rotaId, nunota, lista, ocsPor) {
    const i = lista.findIndex(e => String(e.nunota) === String(nunota)); if (i < 0) return;
    const mesma = gaveta && !$("#gaveta").hidden && String(gaveta.nunota) === String(lista[i].nunota);
    const rolagemG = mesma && $(".g-corpo") ? $(".g-corpo").scrollTop : 0;
    $(".gaveta-caixa").classList.toggle("abrindo", $("#gaveta").hidden);
    gaveta = { rota: rotaId, nunota: lista[i].nunota, lista, ocsPor };
    history.replaceState(null, "", "#/rota/" + encodeURIComponent(rotaId) + "/entrega/" + lista[i].nunota);
    const e = lista[i];
    const campo = (rot, val) => val == null || val === "" ? "" : `<div class="g-campo"><span>${rot}</span><div>${val}</div></div>`;
    const itens = (e.itens || []).slice().sort((a, b) => a.sequencia - b.sequencia);
    const ocs = (ocsPor[e.nunota] || []);
    const fotos = [["canhotos", e.canhoto_arquivo, "Canhoto"], ["canhotos", e.foto_ocorrencia, "Foto da devolução"], ["canhotos", e.foto_adicional, "Foto extra"]].concat(ocs.filter(o => o.foto).map(o => ["canhotos", o.foto, "Foto da tentativa"])).filter(f => f[1]);
    const pag = e.receber_no_ato ? (e.pagamento_recebido === true ? "Recebido" : e.pagamento_recebido === false ? `<b class="laranja">Não recebido</b>` : "Receber no ato") : "";
    const leitura = { confere: "Nº da nota confere", nao_confere: `<b class="laranja">Nº da nota não confere</b>`, nao_lido: "Não foi possível ler" }[e.canhoto_leitura] || "";
    const mapa = e.lat != null && e.lng != null ? `<a href="https://www.google.com/maps?q=${e.lat},${e.lng}" target="_blank" rel="noopener">Ver no mapa</a>` : "";
    const tel = e.telefone ? `<a href="tel:${esc(soDigitos(e.telefone))}">${esc(e.telefone)}</a>` : "";
    $("#gaveta-conteudo").innerHTML = `
      <div class="g-cab"><div><div class="kicker">${docNome(e)}${e.tipo ? " · " + esc(e.tipo) : ""}</div><h2>${esc(e.cliente || "")}</h2><div style="margin-top:6px">${chipSit(e.situacao)}</div></div>
        <button type="button" class="popup-x" id="gaveta-fechar" aria-label="Fechar">×</button></div>
      <div class="g-corpo">
        <section><h3>Entrega</h3><div class="g-grade">
          ${campo("Sequência realizada", e.seq_realizada ?? "—")}${campo("Sequência sugerida", e.seq_sugerida ?? "—")}
          ${campo("Encerrada em", e.encerrada_em ? diaHora(e.encerrada_em) : "Em aberto")}${campo("Local da baixa", mapa)}
          ${campo("Motivo da devolução", e.motivo_devolucao ? esc(e.motivo_devolucao) : "")}${campo("Canhoto", leitura)}
          ${campo("Substitui", e.substitui ? "documento " + e.substitui : "")}${campo("Substituída por", e.substituida_por ? "documento " + e.substituida_por : "")}
        </div></section>
        <section><h3>Cliente</h3><div class="g-grade">
          ${campo("Endereço", esc([e.endereco, e.bairro].filter(Boolean).join(", ")))}${campo("Cidade", esc([e.cidade, e.uf].filter(Boolean).join(" - ")))}
          ${campo("CEP", esc(e.cep || ""))}${campo("Telefone", tel)}${campo("Código no Sankhya", e.cod_cliente)}${campo("Adicional logística", e.adicional_logistica == null ? "" : e.adicional_logistica ? "Sim" : "Não")}
        </div></section>
        <section><h3>Valores</h3><div class="g-grade">
          ${campo("Valor", reais(e.valor))}${campo("Peso", kgFmt(e.peso_kg))}${campo("Peso entregue", e.peso_entregue_kg != null ? kgFmt(e.peso_entregue_kg) : "")}
          ${campo("Negociação", esc(e.tipo_negociacao || ""))}${campo("Pagamento", pag)}
        </div></section>
        ${ocs.length ? `<section><h3>Ocorrências</h3><ul class="itens">${ocs.map(o => `<li>${diaHora(o.ocorrido_em)} · ${esc({ devolucao_total: "Devolução total", devolucao_parcial: "Devolução parcial", nao_entregue: "Tentativa sem entrega" }[o.tipo] || o.tipo)}${o.motivo ? " · " + esc(o.motivo) : ""}${o.observacao ? " · " + esc(o.observacao) : ""}</li>`).join("")}</ul></section>` : ""}
        ${fotos.length || e.danfe_arquivo ? `<section><h3>Arquivos</h3><div class="g-fotos">${fotos.map(f => `<button type="button" class="g-foto" data-b="${f[0]}" data-c="${esc(f[1])}"><img alt="" data-src-b="${f[0]}" data-src-c="${esc(f[1])}"><span>${f[2]}</span></button>`).join("")}</div>
          ${e.danfe_arquivo ? `<button type="button" class="btn2" data-b="notas" data-c="${esc(e.danfe_arquivo)}" data-pdf="1" style="margin-top:8px">Abrir nota (PDF)</button>` : ""}</section>` : ""}
        <section><h3>Itens</h3>${itens.length ? `<table class="t"><thead><tr><th>Produto</th><th class="num">Qtd</th><th class="num">Peso</th><th class="num">Devolvido</th></tr></thead><tbody>${itens.map(t => `<tr><td>${esc(nomeItem(t))}</td><td class="num">${qtdUn(t.qtd, t)}</td><td class="num">${t.peso_kg != null ? kgFmt(t.peso_kg) : "—"}</td><td class="num">${t.qtd_devolvida ? `<b class="laranja">${qtdUn(t.qtd_devolvida, t)}</b>` : "—"}</td></tr>`).join("")}</tbody></table>` : `<div class="pequeno muted">Sem itens.</div>`}</section>
      </div>
      <div class="g-pe"><button type="button" class="btn2" id="g-ant" ${i === 0 ? "disabled" : ""}>‹ Anterior</button><span class="pequeno muted">${i + 1} de ${lista.length}</span><button type="button" class="btn2" id="g-prox" ${i === lista.length - 1 ? "disabled" : ""}>Próxima ›</button></div>`;
    $("#gaveta").hidden = false;
    if (rolagemG) $(".g-corpo").scrollTop = rolagemG;
    $$("#gaveta tr.sel-entrega").forEach(x => x.classList.remove("sel-entrega"));
    $$(`tr[data-nunota]`).forEach(tr => tr.classList.toggle("sel-entrega", tr.dataset.nunota === String(e.nunota)));
    $("#gaveta-fechar").onclick = fecharGaveta;
    $("#g-ant").onclick = () => abrirGaveta(rotaId, lista[i - 1].nunota, lista, ocsPor);
    $("#g-prox").onclick = () => abrirGaveta(rotaId, lista[i + 1].nunota, lista, ocsPor);
    $$("#gaveta [data-b]").forEach(b => b.onclick = () => verArquivo(b.dataset.b, b.dataset.c, !!b.dataset.pdf));
    $$("#gaveta img[data-src-c]").forEach(async img => { try { img.src = await linkArquivo(img.dataset.srcB, img.dataset.srcC); } catch (err) { img.remove(); } });
  }
  function fecharGaveta() {
    $("#gaveta").hidden = true; gaveta = null;
    $$("tr.sel-entrega").forEach(x => x.classList.remove("sel-entrega"));
    if (/\/entrega\//.test(location.hash)) history.replaceState(null, "", location.hash.replace(/\/entrega\/.*$/, ""));
  }


  /* ---------- pedaços de tela ---------- */
  const kpi = (rot, val, det, tracejado) => `<div class="kpi${tracejado ? " tracejado" : ""}"><div class="rot">${rot}</div><div class="val">${val}</div>${det ? `<div class="det">${det}</div>` : ""}</div>`;
  const barra = (p, grossa) => `<div class="barra${grossa ? " grossa" : ""}"><i style="width:${Math.max(0, Math.min(100, p || 0)).toFixed(1)}%"></i></div>`;
  const opcoes = (lista, sel) => lista.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(sel) ? " selected" : ""}>${esc(t)}</option>`).join("");
  const carregando = t => `<div class="topo"><div><div class="kicker">${t}</div><h1>${t}</h1><p class="sub">Carregando…</p></div></div>`;
  function erroTela(e) { return `<div class="cartao pad"><p class="erro">Não foi possível carregar: ${esc(e.message)}</p><p class="pequeno muted">Se continuar, saia e entre de novo.</p></div>`; }

  // métricas por grupo (motorista, rota ou região)
  function metricas(rotas, ents, ocs) {
    const entsPor = agrupar(ents.filter(e => !e.substitui), e => e.rota_id);
    const ocsPor = agrupar(ocs, o => o.rota_id);
    let docs = 0, dev = 0, oc = 0, pProg = 0, pEnt = 0, valor = 0, pPago = 0, n = 0;
    for (const r of rotas) {
      n++; docs += Number(r.qtd_documentos || 0);
      dev += (entsPor[r.id] || []).filter(e => ehDevolucao(e.situacao)).length;
      oc += (ocsPor[r.id] || []).length;
      if (r.concluida_em) { pProg += Number(r.peso_programado_kg || 0); pEnt += Number(r.peso_entregue_kg || 0); }
      if (r.valor_pago != null) { valor += Number(r.valor_pago); pPago += Number(r.peso_entregue_kg || 0); }
    }
    return { n, docs, dev, oc, pProg, pEnt, valor, pPago };
  }

  /* ---------- tela: painel ---------- */
  let grupoDesemp = "motorista";
  async function telaPainel(el) {
    if (!silencioso) el.innerHTML = carregando("Painel");
    const d30 = diasAtras(30), hj = hoje();
    const [rotas, ents, ocs] = await Promise.all([rotasDesde(d30), entregasDesde(d30), ocorrenciasDesde(new Date(Date.now() - 30 * 864e5).toISOString())]);
    cache.painel = { rotas, ents, ocs };
    const doDia = rotas.filter(r => r.data_inicio === hj || (r.iniciada_em && !r.concluida_em));
    const idsDia = new Set(doDia.map(r => r.id));
    const entsDia = ents.filter(e => idsDia.has(e.rota_id));
    const ocsDia = ocs.filter(o => idsDia.has(o.rota_id));
    const est = agrupar(doDia, r => estadoRota(r).k);
    const docs = doDia.reduce((s, r) => s + Number(r.qtd_documentos || 0), 0);
    const encer = doDia.reduce((s, r) => s + Number(r.qtd_encerradas || 0), 0);
    const comCanhoto = entsDia.filter(e => e.situacao === "entregue" && !e.substitui).length;
    const devs = entsDia.filter(e => ehDevolucao(e.situacao));
    const devT = devs.filter(e => e.situacao === "devolvida_total").length;
    const pProg = doDia.reduce((s, r) => s + Number(r.peso_programado_kg || 0), 0);
    const pEnt = doDia.reduce((s, r) => s + Number(r.peso_entregue_kg || 0), 0);
    const alertas = montarAlertas(doDia, entsDia, ocsDia);
    const m30 = metricas(rotas.filter(r => r.concluida_em), ents, []);
    const entsPor = agrupar(entsDia, e => e.rota_id);

    const linhasRota = doDia.sort((a, b) => (estadoRota(a).k === "em_rota" ? 0 : 1) - (estadoRota(b).k === "em_rota" ? 0 : 1) || a.ordemcarga - b.ordemcarga).map(r => {
      const e = estadoRota(r); const p = paradaDaRota(r, entsPor[r.id] || []);
      const temDev = (entsPor[r.id] || []).some(x => ehDevolucao(x.situacao));
      const ult = (entsPor[r.id] || []).filter(x => x.encerrada_em).map(x => x.encerrada_em).sort().pop();
      const chip = p ? `<span class="chip c-laranja">Parada há ${minutos(p.ms)}</span>` : temDev && e.k !== "concluida" ? `<span class="chip c-laranja">Com devolução</span>` : `<span class="chip ${e.c}">${e.t}</span>`;
      const pr = r.qtd_documentos ? 100 * r.qtd_encerradas / r.qtd_documentos : 0;
      return `<tr class="clicavel" data-rota="${esc(r.id)}"><td><a class="oc" href="#/rota/${encodeURIComponent(r.id)}">${r.ordemcarga}</a></td><td>${esc(r.motorista || "")}</td><td>${esc(r.regiao || "—")}</td>
        <td><div style="display:flex;align-items:center;gap:8px"><div style="flex:1">${barra(pr)}</div><span class="pequeno">${r.qtd_encerradas}/${r.qtd_documentos}</span></div></td>
        <td class="num">${kgFmt(r.peso_programado_kg)}</td><td>${ult ? horaBR(ult) : "—"}</td><td>${chip}</td></tr>`;
    }).join("");

    const porReg = agrupar(doDia, r => r.regiao || "Sem região");
    const regioes = Object.keys(porReg).sort().map(k => {
      const t = porReg[k].reduce((s, r) => s + Number(r.qtd_documentos || 0), 0), en = porReg[k].reduce((s, r) => s + Number(r.qtd_encerradas || 0), 0);
      return `<div class="regiao"><div><span>${esc(k)}</span><b>${en} / ${t}</b></div>${barra(t ? 100 * en / t : 0, true)}</div>`;
    }).join("");

    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Seu Ninico · Logística própria MG</div><h1>Painel de entregas</h1>
        <p class="sub">${new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: FUSO })} · atualizado às ${horaBR(new Date())} · atualiza sozinho a cada minuto</p></div>
        <div class="topo-botoes"><button class="btn2" type="button" id="atualizar">Atualizar agora</button>
        <button class="btn" type="button" id="carregar-rotas"${carga.ativa ? " disabled" : ""}>${carga.ativa ? "Carregando rotas…" : "Carregar rotas"}</button></div></div>
      ${htmlCarga()}
      <div class="kpis">
        ${kpi("Rotas do dia", doDia.length, `${(est.em_rota || []).length} em rota · ${(est.concluida || []).length} concluídas · ${(est.a_sair || []).length} a sair`)}
        ${kpi("Entregas encerradas", `${encer} <small>de ${docs}</small>`, `${comCanhoto} com canhoto · ${devs.length} com devolução` + barra(docs ? 100 * encer / docs : 0))}
        ${kpi("Devoluções", `<span class="${devs.length ? "laranja" : ""}">${devs.length}</span>`, `${devT} totais · ${devs.length - devT} parciais`)}
        ${kpi("Alertas", `<span class="${alertas.length ? "laranja" : ""}">${alertas.length}</span>`, "devolução, rota parada, canhoto, pagamento")}
        ${kpi("Kg entregue / programado", `${pct(pEnt, pProg)} <small>${kgFmt(pEnt)} de ${kgFmt(pProg)}</small>`, "rotas de hoje")}
        ${kpi("Valor pago por kg entregue", m30.pPago ? reais(m30.valor / m30.pPago) : "R$ —", m30.pPago ? "rotas concluídas com valor, últimos 30 dias" : "lançado em Fechamentos", !m30.pPago)}
      </div>
      <div class="linha">
        <div class="cartao largo"><div class="cartao-cab"><h2>Motoristas em rota</h2><span class="pequeno muted">Clique na rota para ver as entregas</span></div>
          ${doDia.length ? `<div class="rolagem"><table class="t" style="min-width:720px"><thead><tr><th>OC</th><th>Motorista</th><th>Região</th><th style="width:22%">Progresso</th><th class="num">Peso</th><th>Última baixa</th><th>Status</th></tr></thead><tbody>${linhasRota}</tbody></table></div>` : `<div class="vazio">Nenhuma rota para hoje ainda. As rotas aparecem depois que o sincronizador envia as ordens de carga.</div>`}
        </div>
        <div class="cartao estreito"><div class="cartao-cab"><h2>Alertas</h2><a class="pequeno" href="#/alertas">${alertas.length} hoje · ver tela de alertas</a></div>
          <div class="alertas">${alertas.length ? alertas.slice(0, 12).map(htmlAlerta).join("") : `<div class="pequeno muted">Nenhum alerta. Tudo normal por enquanto.</div>`}
          ${alertas.length > 12 ? `<a class="pequeno" href="#/alertas">Ver todos os ${alertas.length} alertas</a>` : ""}</div>
        </div>
      </div>
      <div class="linha">
        <div class="cartao largo"><div class="cartao-cab"><h2>Desempenho</h2><div class="abas" role="group" aria-label="Agrupar por">
          ${[["motorista", "Por motorista"], ["rota", "Por rota"], ["regiao", "Por região"], ["geral", "Geral"]].map(([k, t]) => `<button type="button" class="aba${grupoDesemp === k ? " on" : ""}" data-grupo="${k}">${t}</button>`).join("")}
          <span class="pequeno muted" style="align-self:center;padding-left:6px">Rotas concluídas, últimos 30 dias</span></div></div>
          <div id="desemp"></div>
        </div>
        <div class="cartao estreito pad" style="display:flex;flex-direction:column;gap:14px"><div style="display:flex;justify-content:space-between"><h2>Entregas por região</h2><span class="pequeno muted">hoje</span></div>
          ${regioes || `<div class="pequeno muted">Sem rotas hoje.</div>`}<div class="pequeno muted">Região = campo Região da ordem de carga no Sankhya.</div></div>
      </div>`;
    desenharDesempenho();
    $("#atualizar").onclick = () => rotear(true);
    $("#carregar-rotas").onclick = carregarRotas;
    ligarFecharCarga();
    $$(".aba[data-grupo]").forEach(b => b.onclick = () => { grupoDesemp = b.dataset.grupo; $$(".aba[data-grupo]").forEach(x => x.classList.toggle("on", x === b)); desenharDesempenho(); });
    $$("tr[data-rota]").forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = "#/rota/" + encodeURIComponent(tr.dataset.rota); });
  }
  /* ---------- botão "Carregar rotas": pede ao sincronizador do PC da empresa ---------- */
  // O painel grava um pedido no Supabase; o programa "atendente" no PC da empresa vê o pedido,
  // roda a sincronização com o Sankhya e devolve ok ou erro. Se o atendente não der sinal de vida,
  // o painel avisa que a sincronização não pôde rodar.
  const carga = { ativa: false, msg: null, tipo: "" };
  const CARGA_SEM_SINAL_S = 60, CARGA_ESPERA_S = 30, CARGA_MAX_S = 6 * 60;
  function htmlCarga() {
    if (!carga.msg && !carga.ativa) return '<div id="carga-status" hidden></div>';
    const cls = carga.ativa ? "carga-info" : carga.tipo === "erro" ? "carga-erro" : "carga-ok";
    const txt = carga.ativa ? "Carregando rotas do Sankhya… costuma levar menos de um minuto." : carga.msg;
    return `<div id="carga-status" class="carga ${cls}" role="status"><span>${esc(txt)}</span>${carga.ativa ? "" : '<button type="button" class="lnk" id="carga-fechar">fechar</button>'}</div>`;
  }
  function ligarFecharCarga() { const fx = $("#carga-fechar"); if (fx) fx.onclick = () => { carga.msg = null; desenharCarga(); }; }
  function desenharCarga() {
    const a = $("#carga-status"); if (a) { a.outerHTML = htmlCarga(); ligarFecharCarga(); }
    const b = $("#carregar-rotas"); if (b) { b.disabled = carga.ativa; b.textContent = carga.ativa ? "Carregando rotas…" : "Carregar rotas"; }
  }
  function fimCarga(tipo, msg) { carga.ativa = false; carga.tipo = tipo; carga.msg = msg; desenharCarga(); }
  async function carregarRotas() {
    if (carga.ativa) return;
    carga.ativa = true; carga.msg = null; desenharCarga();
    let pedido;
    try { pedido = await rpc("pedir_carga_rotas"); }
    catch (e) { fimCarga("erro", "Não foi possível pedir a carga das rotas: " + e.message); return; }
    const t0 = Date.now(); let falhasRede = 0;
    while (true) {
      await new Promise(r => setTimeout(r, 3000));
      const seg = (Date.now() - t0) / 1000;
      let p, st;
      try {
        [p] = await chamar(`/rest/v1/cargas_sankhya?id=eq.${pedido.id}&select=*`);
        [st] = await chamar("/rest/v1/sincronizador_status?id=eq.1&select=visto_em,maquina");
        falhasRede = 0;
      } catch (e) {
        if (++falhasRede >= 5) { fimCarga("erro", "Sem conexão com a nuvem para acompanhar a carga. Tente de novo."); return; }
        continue;
      }
      if (!p) { fimCarga("erro", "O pedido de carga não foi encontrado. Tente de novo."); return; }
      if (p.status === "ok") {
        const n = `${p.rotas || 0} rotas e ${p.entregas || 0} entregas às ${horaBR(p.terminado_em)}`;
        fimCarga(p.mensagem ? "erro" : "ok", p.mensagem ? `Rotas carregadas (${n}). Atenção: ${p.mensagem}` : `Rotas carregadas: ${n}.`);
        rotear(true); return;
      }
      if (p.status === "erro") { fimCarga("erro", "A sincronização não conseguiu rodar. " + (p.mensagem || "Veja o log no PC do sincronizador.")); return; }
      const semSinal = !st || !st.visto_em || (Date.now() - new Date(st.visto_em)) / 1000 > CARGA_SEM_SINAL_S;
      if (p.status === "pendente" && semSinal && seg > CARGA_ESPERA_S) {
        fimCarga("erro", "A sincronização não pôde rodar: o sincronizador não está ligado no PC da empresa" +
          (st && st.visto_em ? ` (último sinal ${diaHora(st.visto_em)})` : "") +
          '. Abra "Carregar rotas - atendente" nesse PC e clique de novo.');
        return;
      }
      if (seg > CARGA_MAX_S) { fimCarga("erro", "A sincronização está demorando demais. Veja o log no PC do sincronizador e tente de novo."); return; }
    }
  }

  function desenharDesempenho() {
    const { rotas, ents, ocs } = cache.painel; const alvo = $("#desemp"); if (!alvo) return;
    const conc = rotas.filter(r => r.concluida_em);
    if (!conc.length) { alvo.innerHTML = `<div class="vazio">Ainda não há rotas concluídas nos últimos 30 dias.</div>`; return; }
    const chave = { motorista: r => r.motorista || "—", rota: r => r.id, regiao: r => r.regiao || "Sem região", geral: () => "Todas as rotas" }[grupoDesemp];
    const g = agrupar(conc, chave);
    const linhas = Object.keys(g).map(k => {
      const m = metricas(g[k], ents, ocs); const r0 = g[k][0];
      const nome = grupoDesemp === "rota" ? `<a class="oc" href="#/rota/${encodeURIComponent(k)}">OC ${r0.ordemcarga}</a> <span class="pequeno muted">${dataBR(r0.data_inicio)} · ${esc(r0.motorista || "")}</span>` : esc(k);
      return { k, m, html: `<tr><td>${nome}</td><td class="num">${m.n}</td><td class="num">${m.docs}</td><td class="num">${pct(m.pEnt, m.pProg)}</td><td class="num">${pct(m.dev, m.docs)}</td><td class="num">${m.oc}</td><td class="num">${m.pPago ? reais(m.valor / m.pPago) : "—"}</td></tr>` };
    }).sort((a, b) => grupoDesemp === "rota" ? 0 : b.m.docs - a.m.docs);
    alvo.innerHTML = `<div class="rolagem"><table class="t" style="min-width:720px"><thead><tr><th>${{ motorista: "Motorista", rota: "Rota", regiao: "Região", geral: "" }[grupoDesemp]}</th><th class="num">Rotas</th><th class="num">Entregas</th><th class="num">Kg entregue / programado</th><th class="num">Devoluções</th><th class="num">Ocorrências</th><th class="num">R$ pago / kg entregue</th></tr></thead><tbody>${linhas.slice(0, 60).map(l => l.html).join("")}</tbody></table></div>`;
  }

  /* ---------- tela: rotas ---------- */
  let filtroRotas = { busca: "", motorista: "", status: "", regiao: "", periodo: "7" };
  async function telaRotas(el) {
    if (!silencioso) el.innerHTML = carregando("Rotas");
    const dias = Number(filtroRotas.periodo);
    const desde = dias === 0 ? hoje() : diasAtras(dias);
    let [rotas, ents] = await Promise.all([rotasDesde(desde), entregasDesde(desde)]);
    const mots = [...new Set(rotas.map(r => r.motorista).filter(Boolean))].sort();
    const regs = [...new Set(rotas.map(r => r.regiao).filter(Boolean))].sort();
    let lista = rotas;
    if (filtroRotas.motorista) lista = lista.filter(r => r.motorista === filtroRotas.motorista);
    if (filtroRotas.regiao) lista = lista.filter(r => r.regiao === filtroRotas.regiao);
    if (filtroRotas.status) lista = lista.filter(r => estadoRota(r).k === filtroRotas.status);
    const b = filtroRotas.busca.trim();
    if (b) {
      const nb = norm(b), dig = soDigitos(b);
      let achou = new Set(ents.filter(e => norm(e.cliente).includes(nb) || norm(e.cidade).includes(nb) || (dig && (String(e.numnota || "") === dig || String(e.nunota) === dig))).map(e => e.rota_id));
      // endereço e código do cliente: busca no servidor
      try {
        const termo = b.replace(/[(),*]/g, " ").trim();
        const ors = [`endereco.ilike.*${termo}*`, `bairro.ilike.*${termo}*`];
        if (dig && dig.length < 10) ors.push(`cod_cliente.eq.${dig}`);
        const extra = await todos(`/rest/v1/entregas?select=rota_id,rotas!inner(data_inicio)&rotas.data_inicio=gte.${desde}&or=(${encodeURIComponent(ors.join(","))})`);
        extra.forEach(x => achou.add(x.rota_id));
      } catch (e) { }
      lista = lista.filter(r => achou.has(r.id) || String(r.ordemcarga) === dig || norm(r.motorista).includes(nb));
    }
    const devPor = agrupar(ents.filter(e => ehDevolucao(e.situacao)), e => e.rota_id);
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Rotas</div><h1>Todas as rotas</h1><p class="sub">Em andamento e concluídas</p></div></div>
      <form class="cartao pad filtros" id="f-rotas">
        <label class="largo">Buscar<input name="busca" value="${esc(filtroRotas.busca)}" placeholder="Nº da nota ou pedido, OC, cliente, cidade ou endereço"></label>
        <label>Motorista<select name="motorista">${opcoes([["", "Todos"], ...mots.map(m => [m, m])], filtroRotas.motorista)}</select></label>
        <label>Status<select name="status">${opcoes([["", "Todas"], ["em_rota", "Em rota"], ["concluida", "Concluídas"], ["a_sair", "A sair"]], filtroRotas.status)}</select></label>
        <label>Região<select name="regiao">${opcoes([["", "Todas"], ...regs.map(m => [m, m])], filtroRotas.regiao)}</select></label>
        <label>Período<select name="periodo">${opcoes([["0", "Hoje em diante"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"]], filtroRotas.periodo)}</select></label>
        <button class="btn" type="submit">Filtrar</button>
      </form>
      <div class="cartao"><div class="cartao-cab"><h2>${lista.length} ${lista.length === 1 ? "rota" : "rotas"}</h2><span class="pequeno muted">Clique na rota para ver entregas, canhotos e devoluções</span></div>
      ${lista.length ? `<div class="rolagem"><table class="t" style="min-width:960px"><thead><tr><th>OC</th><th>Data</th><th>Motorista</th><th>Região</th><th class="num">Entregas</th><th class="num">Kg entregue</th><th class="num">Devoluções</th><th>Status</th></tr></thead><tbody>
        ${lista.map(r => { const e = estadoRota(r); return `<tr class="clicavel" data-rota="${esc(r.id)}"><td><a class="oc" href="#/rota/${encodeURIComponent(r.id)}">${r.ordemcarga}</a></td><td>${dataBR(r.data_inicio)}</td><td>${esc(r.motorista || "")}</td><td>${esc(r.regiao || "—")}</td><td class="num">${r.qtd_encerradas} / ${r.qtd_documentos}</td><td class="num">${pct(r.peso_entregue_kg, r.peso_programado_kg)} de ${kgFmt(r.peso_programado_kg)}</td><td class="num">${(devPor[r.id] || []).length}</td><td><span class="chip ${e.c}">${e.t}</span></td></tr>`; }).join("")}
      </tbody></table></div>` : `<div class="vazio">Nenhuma rota com esses filtros.</div>`}</div>`;
    $("#f-rotas").onsubmit = ev => { ev.preventDefault(); const f = new FormData(ev.target); filtroRotas = Object.fromEntries(f.entries()); rotear(true); };
    $$("#f-rotas select").forEach(s => s.onchange = () => $("#f-rotas").requestSubmit());
    $$("tr[data-rota]").forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = "#/rota/" + encodeURIComponent(tr.dataset.rota); });
  }


  /* ---------- fechamento: extrato da rota ---------- */
  const PEND_LOJA = "Adicional logística sem informação";
  const TIPOS_AJ = [
    ["valor_combinado", "Valor combinado (substitui o cálculo)", "R$"],
    ["acrescimo", "Acréscimo", "R$"],
    ["desconto", "Desconto", "R$"],
    ["km", "Corrigir KM rodado", "km"],
    ["bonus_conceder", "Conceder bônus de conclusão de rota", ""],
    ["bonus_retirar", "Retirar bônus de conclusão de rota", ""],
    ["saida_diaria", "Marcar como diária (1ª saída)", ""],
    ["saida_recarga", "Marcar como recarga", ""]
  ];
  const nomeAj = t => t === "pedagio" ? "Pedágio / outros" : (TIPOS_AJ.find(x => x[0] === t) || [t, t])[1];
  const numBR = t => { t = String(t || "").trim(); return t === "" ? null : Number(t.replace(/\./g, "").replace(",", ".")); };
  async function salvarPedagio(inp) {
    const val = numBR(inp.value);
    if (val != null && (isNaN(val) || val < 0)) { aviso("Valor inválido."); return; }
    inp.disabled = true;
    try { await rpc("gestor_definir_pedagio", { p_rota: inp.dataset.pedagio, p_valor: val }); aviso("Pedágio / descarga salvo."); rotear(true); }
    catch (e) { aviso("Não salvou: " + e.message); inp.disabled = false; }
  }
  const pendReais = c => (c && c.pendencias || []).filter(x => !x.startsWith(PEND_LOJA) && !x.startsWith("Rota ainda não concluída"));
  const kmCalc = c => c.km_fonte === "sem" ? "—" : nf(c.km) + " km" + (c.km_fonte === "ajuste" ? " (ajustado)" : "");
  function bonusChave(c, r) {
    if (!c || c.classe !== "FIOR") return "";
    const auto = c.bonus_auto ? "sim" : "não";
    const porque = !c.bonus_auto && c.devolucoes_venda ? `, ${c.devolucoes_venda} ${c.devolucoes_venda === 1 ? "nota de venda não entregue por inteiro" : "notas de venda não entregues por inteiro"}` : "";
    return `<div class="bonus-chave" data-perm="fechamento" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 12px;border:1px solid #D5D9E0;border-radius:8px;background:#fff">
      <label style="display:flex;flex-direction:row;align-items:center;gap:8px;cursor:pointer;margin:0"><input type="checkbox" data-bonus="${esc(r.id)}" ${c.bonus ? "checked" : ""} style="width:18px;height:18px"> <b>Bônus de conclusão de rota</b></label>
      <span class="pequeno muted">Pelo cálculo: ${auto}${porque}${c.bonus_fonte === "manual" ? ` · <b class="laranja">alterado manualmente</b>` : ""}</span>
      <input data-bonus-motivo="${esc(r.id)}" placeholder="Motivo da alteração (opcional)" style="text-align:left;flex:1;min-width:200px;height:36px">
    </div>`;
  }
  function ligarBonus(el) {
    $$("input[data-bonus]", el).forEach(ch => ch.onchange = async () => {
      const id = ch.dataset.bonus; const m = $(`input[data-bonus-motivo="${CSS.escape(id)}"]`, el);
      ch.disabled = true;
      try { await rpc("gestor_definir_bonus", { p_rota: id, p_bonus: ch.checked, p_motivo: m ? m.value : null }); aviso(ch.checked ? "Bônus ligado." : "Bônus desligado."); rotear(true); }
      catch (e) { aviso("Não salvou: " + e.message); ch.checked = !ch.checked; ch.disabled = false; }
    });
  }
  function extratoHTML(c, concluida, r) {
    if (!c) return `<div class="cartao pad" id="fechamento"><h2>Valor da rota</h2><p class="sub">Sem cálculo ainda.</p></div>`;
    const comp = (c.componentes || []).map(x => `<tr><td>${esc(x.item)}</td><td class="muted">${esc(x.detalhe || "")}</td><td class="num">${reais(x.valor)}</td></tr>`).join("");
    const ajs = (c.ajustes || []).map(a => {
      const t = TIPOS_AJ.find(x => x[0] === a.tipo) || [];
      const val = a.valor == null || !t[2] ? "" : t[2] === "R$" ? reais(a.valor) : nf(a.valor) + " km";
      return `<li><b>${esc(nomeAj(a.tipo))}</b>${val ? " · " + val : ""} · ${esc(a.motivo)} <span class="pequeno muted">(${esc(a.autor || "gestor")}, ${diaHora(a.em)})</span> <button type="button" class="lnk" data-remover="${a.id}" data-perm="fechamento" data-ocultar>remover</button></li>`;
    }).join("");
    const pend = (c.pendencias || []).map(x => `<li>${esc(x)}</li>`).join("");
    let bonus = "";
    if (c.classe === "FIOR") {
      let porque = "";
      if (c.bonus_fonte === "manual") porque = " (ajustado)";
      else if (!c.bonus && c.devolucoes_venda) porque = ` (${c.devolucoes_venda} ${c.devolucoes_venda === 1 ? "nota de venda não entregue por inteiro" : "notas de venda não entregues por inteiro"})`;
      bonus = ` · Bônus de conclusão: <b>${c.bonus ? "sim" : "não"}</b>${porque}`;
    }
    const saida = c.saida !== c.saida_auto ? " (ajustada)" : " (automático: " + (c.saida_auto === "diaria" ? "1ª OC do motorista no dia" : "não é a 1ª OC do dia") + ")";
    return `<div class="cartao" id="fechamento"><div class="cartao-cab"><h2>Valor da rota${concluida ? "" : " (prévia)"}</h2><span class="pequeno muted">${esc(c.regra || "")} · tabela de preços desde ${dataBR(c.precos_desde)}</span></div>
      <div class="pad" style="display:flex;flex-direction:column;gap:12px">
        <div class="pequeno">Veículo: <b>${esc(c.veiculo || "não cadastrado")}</b> · Saída: <b>${c.saida === "diaria" ? "diária" : "recarga"}</b>${saida} · KM: <b>${kmCalc(c)}</b> · Peso carregado: <b>${kgFmt(c.peso_kg)}</b>${bonus}</div>
        ${bonusChave(c, r)}
        <table class="t"><thead><tr><th>Item</th><th>Cálculo</th><th class="num">Valor</th></tr></thead><tbody>${comp || `<tr><td colspan="3" class="muted">Nenhum item.</td></tr>`}
          <tr><td><b>Calculado</b></td><td></td><td class="num"><b>${reais(c.calculado)}</b></td></tr>
          ${c.valor_combinado != null ? `<tr><td><b>Valor combinado</b></td><td class="muted">substitui o cálculo</td><td class="num"><b>${reais(c.valor_combinado)}</b></td></tr>` : ""}
          <tr><td><b>Total a pagar</b></td><td></td><td class="num"><b style="font-size:16px">${reais(c.total)}</b></td></tr></tbody></table>
        ${pend ? `<div><div class="pequeno muted">Atenção</div><ul class="itens laranja">${pend}</ul></div>` : ""}
        ${ajs ? `<div><div class="pequeno muted">Ajustes manuais</div><ul class="itens">${ajs}</ul></div>` : ""}
        <div class="filtros" data-perm="fechamento" style="align-items:flex-end"><label>Pedágio / descarga (R$)<input data-pedagio="${esc(r.id)}" inputmode="decimal" placeholder="0,00" style="width:140px" value="${r.pedagio_descarga != null ? nf(r.pedagio_descarga, 2) : ""}"></label><span class="pequeno muted" style="padding-bottom:10px">Salva ao sair do campo e entra no valor da rota.</span></div>
        <form id="f-ajuste" class="filtros" data-perm="fechamento" data-ocultar style="align-items:flex-end">
          <label>Ajuste<select name="tipo">${TIPOS_AJ.filter(t => !t[0].startsWith("bonus")).map(t => `<option value="${t[0]}" data-un="${t[2]}">${esc(t[1])}</option>`).join("")}</select></label>
          <label id="aj-valor">Valor<input name="valor" inputmode="decimal" placeholder="0,00" style="width:110px"></label>
          <label style="flex:1;min-width:220px">Motivo *<input name="motivo" required placeholder="Ex.: combinado com a logística"></label>
          <button class="btn" type="submit">Lançar ajuste</button>
        </form>
      </div></div>`;
  }
  function ligarExtrato(el, id) {
    ligarBonus(el);
    $$("input[data-pedagio]", el).forEach(inp => inp.onchange = () => salvarPedagio(inp));
    const f = $("#f-ajuste", el); if (!f) return;
    const atual = () => { const un = f.tipo.selectedOptions[0].dataset.un; $("#aj-valor", el).hidden = !un; f.valor.placeholder = un === "km" ? "km" : "0,00"; };
    f.tipo.onchange = atual; atual();
    f.onsubmit = async ev => {
      ev.preventDefault();
      const un = f.tipo.selectedOptions[0].dataset.un; let val = null;
      if (un) {
        const t = f.valor.value.trim(); val = Number(t.replace(/\./g, "").replace(",", "."));
        if (t === "" || isNaN(val) || val < 0) { aviso("Informe um valor válido."); return; }
      }
      const btn = $("button[type=submit]", f); btn.disabled = true;
      try { await rpc("gestor_ajustar_rota", { p_rota: id, p_tipo: f.tipo.value, p_valor: val, p_motivo: f.motivo.value }); aviso("Ajuste lançado."); rotear(true); }
      catch (e) { aviso("Não lançou: " + e.message); btn.disabled = false; }
    };
    $$("button[data-remover]", el).forEach(b => b.onclick = async () => {
      if (!window.confirm("Remover este ajuste? Ele continua registrado como removido.")) return;
      try { await rpc("gestor_remover_ajuste", { p_id: Number(b.dataset.remover) }); aviso("Ajuste removido."); rotear(true); }
      catch (e) { aviso("Não removeu: " + e.message); }
    });
  }

  /* ---------- tela: detalhe da rota ---------- */
  async function telaRota(el, id) {
    if (!silencioso) el.innerHTML = carregando("Rota");
    const eid = encodeURIComponent(id);
    const [rs, ents, ocs] = await Promise.all([
      chamar(`/rest/v1/rotas_resumo?select=*&id=eq.${eid}`),
      todos(`/rest/v1/entregas?select=*,itens(*)&rota_id=eq.${eid}&order=nunota.asc`),
      todos(`/rest/v1/ocorrencias?select=*&rota_id=eq.${eid}&order=ocorrido_em.asc`)
    ]);
    const r = rs && rs[0];
    if (!r) { el.innerHTML = `<a class="voltar" href="#/rotas">‹ Voltar para rotas</a><div class="cartao pad">Rota não encontrada.</div>`; return; }
    const est = estadoRota(r);
    let calc = r.calculo;
    if (!calc) { try { calc = await rpc("gestor_previa_rota", { p_rota: id }); } catch (e) { calc = null; } }
    const ocsPor = agrupar(ocs, o => o.nunota);
    const enc = ents.filter(e => e.seq_realizada != null).sort((a, b) => a.seq_realizada - b.seq_realizada || new Date(a.encerrada_em) - new Date(b.encerrada_em));
    const abertas = ents.filter(e => e.seq_realizada == null).sort((a, b) => (a.seq_sugerida || 999) - (b.seq_sugerida || 999) || a.nunota - b.nunota);
    let maxSug = 0, fora = 0; const foraSet = new Set();
    for (const e of enc) { const s = e.seq_sugerida || 0; if (s < maxSug) { fora++; foraSet.add(e.nunota); } maxSug = Math.max(maxSug, s); }
    const devs = ents.filter(e => ehDevolucao(e.situacao));
    const p = paradaDaRota(r, ents);
    const km = r.km_saida != null && r.km_chegada != null ? Number(r.km_chegada) - Number(r.km_saida) : null;
    const arq = (bucket, cam, rot, pdf) => cam ? `<button type="button" class="lnk" data-b="${bucket}" data-c="${esc(cam)}"${pdf ? ' data-pdf="1"' : ""}>${rot}</button>` : "";
    const lista = enc.concat(abertas);
    const linha = e => {
      const nItens = (e.itens || []).length;
      const oco = (ocsPor[e.nunota] || []).filter(o => o.tipo === "nao_entregue").map(o => `<div class="pequeno muted">Tentativa ${horaBR(o.ocorrido_em)}: ${esc(o.motivo || "")}${o.observacao ? " · " + esc(o.observacao) : ""} ${arq("canhotos", o.foto, "foto")}</div>`).join("");
      const leitura = e.canhoto_leitura === "nao_confere" ? ` <span class="chip c-laranja">NF não confere</span>` : e.canhoto_leitura === "confere" ? ` <span class="pequeno muted">NF confere</span>` : "";
      return `<tr class="clicavel" data-nunota="${e.nunota}"><td>${e.seq_realizada != null ? `<b>${e.seq_realizada}</b>` : "—"}</td><td>${e.seq_sugerida ?? "—"}${foraSet.has(e.nunota) ? ' <span class="pequeno muted">(trocou)</span>' : ""}</td>
        <td>${docNome(e)}${e.tipo ? `<div class="pequeno muted">${esc(e.tipo)}</div>` : ""}${e.substitui ? `<div class="pequeno muted">substitui ${e.substitui}</div>` : ""}</td>
        <td><b>${esc(e.cliente || "")}</b><div class="pequeno muted">${esc([e.endereco, e.bairro].filter(Boolean).join(", "))}</div>${nItens ? `<div class="pequeno muted">${nItens} ${nItens === 1 ? "item" : "itens"}</div>` : ""}${oco}</td>
        <td>${esc(e.cidade || "")}</td><td class="num">${kgFmt(e.peso_kg)}</td><td class="num">${reais(e.valor)}${e.receber_no_ato ? `<div class="pequeno ${e.pagamento_recebido === false ? "laranja" : "muted"}">${e.pagamento_recebido === true ? "recebido" : e.pagamento_recebido === false ? "não recebido" : "receber no ato"}</div>` : ""}</td>
        <td>${chipSit(e.situacao)}${e.motivo_devolucao ? `<div class="pequeno muted">${esc(e.motivo_devolucao)}</div>` : ""}${leitura}</td>
        <td>${e.encerrada_em ? horaBR(e.encerrada_em) : "—"}</td>
        <td><div class="fotos">${arq("canhotos", e.canhoto_arquivo, "Canhoto")}${arq("canhotos", e.foto_ocorrencia, "Foto devolução")}${arq("canhotos", e.foto_adicional, "Foto extra")}${arq("notas", e.danfe_arquivo, "Nota PDF", true)}</div></td></tr>`;
    };
    el.innerHTML = `
      <a class="voltar" href="#/rotas">‹ Voltar para rotas</a>
      <div class="topo"><div><div class="kicker">Ordem de carga ${r.ordemcarga} · ${esc(r.regiao || "sem região")}</div><h1>${esc(r.motorista || "Sem motorista")}</h1>
        <p class="sub">${dataBR(r.data_inicio)} · ${r.iniciada_em ? "saiu " + diaHora(r.iniciada_em) : "ainda não saiu"}${r.concluida_em ? " · concluída " + diaHora(r.concluida_em) : ""} · <span class="chip ${p ? "c-laranja" : est.c}">${p ? "Parada há " + minutos(p.ms) : est.t}</span></p></div>
        ${r.roteiro ? `<div class="cartao pad" style="max-width:520px"><div class="pequeno muted">Observação da rota (roteiro)</div><div style="white-space:pre-line">${esc(r.roteiro)}</div></div>` : ""}</div>
      <div class="kpis">
        ${kpi("Entregas encerradas", `${r.qtd_encerradas} <small>de ${r.qtd_documentos}</small>`, barra(r.qtd_documentos ? 100 * r.qtd_encerradas / r.qtd_documentos : 0))}
        ${kpi("Kg entregue / programado", `${pct(r.peso_entregue_kg, r.peso_programado_kg)} <small>${kgFmt(r.peso_entregue_kg)} de ${kgFmt(r.peso_programado_kg)}</small>`)}
        ${kpi("Devoluções", `<span class="${devs.length ? "laranja" : ""}">${devs.length}</span>`, `${devs.filter(e => e.situacao === "devolvida_total").length} total · ${devs.filter(e => e.situacao === "devolvida_parcial").length} parcial`)}
        ${kpi("Ordem das entregas", fora, "fora da sequência sugerida (só registro)")}
        ${kpi("KM", km != null ? nf(km) + " km" : "—", `saída ${r.km_saida ?? "—"} ${arq("canhotos", r.foto_km_saida, "foto")} · chegada ${r.km_chegada ?? "—"} ${arq("canhotos", r.foto_km_chegada, "foto")}`)}
        ${kpi("Valor da rota", reais(calc ? calc.total : null), r.concluida_em ? (calc && Number(r.peso_entregue_kg) ? reais(calc.total / r.peso_entregue_kg) + " por kg entregue" : "") : "prévia: a rota ainda não terminou", !r.concluida_em)}
      </div>
      <div class="cartao" style="margin-bottom:16px"><div class="cartao-cab"><h2>Entregas da rota</h2><span class="pequeno muted">Clique na entrega para ver os detalhes · ordem realizada, depois as abertas na sequência sugerida</span></div>
        ${ents.length ? `<div class="rolagem"><table class="t" style="min-width:1100px"><thead><tr><th>Realizada</th><th>Sugerida</th><th>Documento</th><th>Cliente</th><th>Cidade</th><th class="num">Peso</th><th class="num">Valor</th><th>Encerramento</th><th>Horário</th><th>Arquivos</th></tr></thead><tbody>${lista.map(linha).join("")}</tbody></table></div>` : `<div class="vazio">Rota sem documentos.</div>`}
      </div>
      ${extratoHTML(calc, !!r.concluida_em, r)}
      <details class="cartao pad" data-perm="admin" data-ocultar style="margin-top:16px"><summary class="laranja" style="cursor:pointer;font-weight:600">Excluir esta rota</summary>
        <p class="sub">Apaga a rota, as entregas, os itens, as ocorrências e os ajustes do painel e do app. Ela não volta na próxima sincronização. Não dá para desfazer.</p>
        <form id="f-excluir-rota" class="filtros" style="align-items:flex-end"><label style="flex:1;min-width:240px">Motivo *<input name="motivo" required placeholder="Ex.: ordem de carga lançada errado"></label>
          <label>Digite o nº da OC (${r.ordemcarga}) *<input name="oc" required inputmode="numeric" style="width:140px"></label><button class="btn" type="submit" style="background:#A33A06">Excluir rota</button></form></details>`;
    $$("button[data-b]", el).forEach(b => b.onclick = () => verArquivo(b.dataset.b, b.dataset.c, !!b.dataset.pdf));
    ligarExtrato(el, id);
    const fx = $("#f-excluir-rota", el);
    if (fx) fx.onsubmit = async ev => {
      ev.preventDefault();
      if (fx.oc.value.trim() !== String(r.ordemcarga)) { aviso("O número da OC não confere."); return; }
      const b = $("button[type=submit]", fx); b.disabled = true;
      try { await rpc("admin_excluir_rota", { p_rota: id, p_motivo: fx.motivo.value }); aviso("Rota " + r.ordemcarga + " excluída."); location.hash = "#/rotas"; }
      catch (e) { aviso("Não excluiu: " + e.message, 6000); b.disabled = false; }
    };
    $$("tr[data-nunota]", el).forEach(tr => tr.onclick = ev => { if (ev.target.closest("a, button, input")) return; abrirGaveta(id, tr.dataset.nunota, lista, ocsPor); });
    const mEnt = location.hash.match(/\/entrega\/(\d+)/);
    const reabrir = mEnt ? mEnt[1] : gaveta && gaveta.rota === id ? gaveta.nunota : null;
    if (reabrir) abrirGaveta(id, reabrir, lista, ocsPor); else if (gaveta) fecharGaveta();
    if (location.hash.endsWith("/fechamento")) { const f = $("#fechamento", el); if (f) setTimeout(() => f.scrollIntoView(), 50); }
  }

  /* ---------- tela: motoristas ---------- */
  async function telaMotoristas(el) {
    if (!silencioso) el.innerHTML = carregando("Motoristas");
    const [ms, rotas] = await Promise.all([motoristas(), todos("/rest/v1/rotas?select=cod_motorista,data_inicio,iniciada_em,concluida_em&order=data_inicio.desc")]);
    const ult = {}, emRota = new Set();
    for (const r of rotas) { if (r.iniciada_em && !ult[r.cod_motorista]) ult[r.cod_motorista] = r.data_inicio; if (r.iniciada_em && !r.concluida_em) emRota.add(r.cod_motorista); }
    const ativos = ms.filter(m => m.ativo).length;
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Motoristas</div><h1>Motoristas</h1><p class="sub">${ms.length} cadastrados · ${ativos} ativos · só entram no app as rotas de motoristas ativos daqui</p></div>
        <a class="btn" href="#/motorista/novo" data-perm="operacao" data-ocultar>+ Cadastrar motorista</a></div>
      <div class="cartao pad filtros"><label class="largo">Buscar<input id="busca-mot" placeholder="Nome, placa, CNPJ, RG ou código"></label>
        <label>Situação<select id="sit-mot">${opcoes([["", "Todos"], ["disp", "Disponível"], ["rota", "Em rota"], ["inativo", "Inativo"]], "")}</select></label></div>
      <div class="cartao"><div class="rolagem"><table class="t" style="min-width:1000px"><thead><tr><th>Motorista</th><th>Código Sankhya</th><th>Documento</th><th>Veículo</th><th>Placa</th><th class="num">Capacidade</th><th>Último dia rodado</th><th>Login no app</th><th>Situação</th></tr></thead><tbody id="lista-mot">
        ${ms.map(m => { const sit = !m.ativo ? "inativo" : emRota.has(m.cod_parceiro) ? "rota" : "disp";
          const chip = { inativo: '<span class="chip c-cinza">Inativo</span>', rota: '<span class="chip c-azul">Em rota</span>', disp: '<span class="chip c-verde">Disponível</span>' }[sit];
          const busca = norm([m.nome, m.placa, m.cpf_cnpj, m.rg, m.cod_parceiro, m.razao_social].join(" "));
          return `<tr class="clicavel" data-cod="${m.cod_parceiro}" data-sit="${sit}" data-busca="${esc(busca)}"><td><a class="oc" href="#/motorista/${m.cod_parceiro}">${esc(m.nome)}</a></td><td>${m.cod_parceiro}</td><td>${esc(m.cpf_cnpj || m.rg || "—")}</td><td>${esc([m.veiculo, m.veiculo_modelo].filter(Boolean).join(" · ") || "—")}</td><td>${esc(m.placa || "—")}</td><td class="num">${m.capacidade_kg ? nf(m.capacidade_kg) + " kg" : "—"}</td><td>${ult[m.cod_parceiro] ? dataBR(ult[m.cod_parceiro]) : "—"}</td><td>${m.usuario_id ? "Sim" : '<span class="laranja">Sem login</span>'}</td><td>${chip}</td></tr>`; }).join("")}
      </tbody></table></div></div>
      <p class="pequeno muted">Último dia rodado = data da última rota iniciada pelo motorista no app.</p>`;
    const filtrar = () => { const b = norm($("#busca-mot").value), s = $("#sit-mot").value; $$("#lista-mot tr").forEach(tr => { tr.hidden = (b && !tr.dataset.busca.includes(b)) || (s && tr.dataset.sit !== s); }); };
    $("#busca-mot").oninput = filtrar; $("#sit-mot").onchange = filtrar;
    $$("tr[data-cod]").forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = "#/motorista/" + tr.dataset.cod; });
  }

  async function telaMotorista(el, cod) {
    const novo = cod === "novo";
    let m = {};
    if (!novo) { const r = await chamar(`/rest/v1/motoristas?select=*&cod_parceiro=eq.${Number(cod)}`); m = (r && r[0]) || null; if (!m) { el.innerHTML = `<a class="voltar" href="#/motoristas">‹ Voltar</a><div class="cartao pad">Motorista não encontrado.</div>`; return; } }
    const v = k => esc(m[k] == null ? "" : m[k]);
    const tipos = ["Fiorino", "HR", "VUC", "3/4", "Toco", "Outro"];
    el.innerHTML = `
      <a class="voltar" href="#/motoristas">‹ Voltar para motoristas</a>
      <div class="topo"><div><div class="kicker">Motoristas</div><h1>${novo ? "Cadastrar motorista" : esc(m.nome)}</h1><p class="sub">${novo ? "Cadastre primeiro o motorista como parceiro no Sankhya e use o código dele aqui." : "Código no Sankhya " + m.cod_parceiro}</p></div></div>
      <form id="f-mot" data-perm="operacao" style="display:flex;flex-direction:column;gap:16px;max-width:980px">
        <section class="cartao secao"><h2>Dados do motorista</h2><div class="grade-form">
          <label>Código do parceiro no Sankhya *<input name="cod_parceiro" inputmode="numeric" required value="${v("cod_parceiro")}" ${novo ? "" : "readonly"}></label>
          <label class="largo">Nome *<input name="nome" required value="${v("nome")}"></label>
          <label>CNPJ ou CPF<input name="cpf_cnpj" value="${v("cpf_cnpj")}"></label>
          <label class="largo">Razão social (MEI)<input name="razao_social" value="${v("razao_social")}"></label>
          <label>RG<input name="rg" value="${v("rg")}"></label>
          <label>CNH<input name="cnh" value="${v("cnh")}"></label>
          <label>Validade da CNH<input name="cnh_validade" type="date" value="${v("cnh_validade")}"></label>
          <label>WhatsApp<input name="whatsapp" value="${v("whatsapp")}" placeholder="(31) 9 0000-0000"></label>
        </div></section>
        <section class="cartao secao"><h2>Veículo</h2><p class="sub">O tipo do veículo é usado no cálculo do valor da rota.</p><div class="grade-form">
          <label>Tipo<select name="veiculo">${opcoes([["", "Selecione"], ...tipos.map(t => [t, t])], m.veiculo || "")}</select></label>
          <label class="largo">Modelo<input name="veiculo_modelo" value="${v("veiculo_modelo")}"></label>
          <label>Placa<input name="placa" value="${v("placa")}" placeholder="AAA0A00"></label>
          <label>Capacidade de carga (kg)<input name="capacidade_kg" inputmode="decimal" value="${v("capacidade_kg")}"></label>
          <label>Situação<select name="ativo">${opcoes([["true", "Ativo (rotas entram no app)"], ["false", "Inativo"]], String(m.ativo !== false))}</select></label>
          <label class="largo">Observação<input name="observacao" value="${v("observacao")}"></label>
        </div></section>
        <p id="erro-mot" class="erro" hidden></p>
        <div class="acoes"><a class="btn2" href="#/motoristas">Cancelar</a><button class="btn" type="submit" data-perm="operacao" data-ocultar>Salvar motorista</button></div>
      </form>
      <form id="f-login" class="cartao secao" data-perm="operacao" style="max-width:980px">
        <h2>Acesso ao app</h2><p class="sub">${m.cpf_login ? "Login atual: CPF " + esc(m.cpf_login) + ". Preencha para trocar a senha." : "O motorista entra no app com CPF e senha."}${novo ? " Salve o motorista antes de criar o login." : ""}</p>
        <div class="grade-form"><label>CPF do login<input name="cpf" inputmode="numeric" value="${v("cpf_login")}" ${novo ? "disabled" : ""}></label>
        <label>Senha (mín. 6)<input name="senha" type="password" autocomplete="new-password" ${novo ? "disabled" : ""}></label>
        <div style="align-self:flex-end"><button class="btn2" type="submit" ${novo ? "disabled" : ""}>${m.usuario_id ? "Trocar senha" : "Criar login"}</button></div></div>
        <p id="erro-login" class="erro" hidden></p>
      </form>`;
    $("#f-mot").onsubmit = async ev => {
      ev.preventDefault();
      const f = Object.fromEntries(new FormData(ev.target).entries());
      const corpo = {};
      for (const [k, val] of Object.entries(f)) corpo[k] = String(val).trim() === "" ? null : String(val).trim();
      corpo.cod_parceiro = Number(soDigitos(f.cod_parceiro));
      corpo.ativo = f.ativo === "true";
      corpo.capacidade_kg = corpo.capacidade_kg ? Number(String(corpo.capacidade_kg).replace(/\./g, "").replace(",", ".")) : null;
      if (corpo.placa) corpo.placa = corpo.placa.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const btn = ev.submitter || $("button[type=submit]", ev.target); btn.disabled = true; $("#erro-mot").hidden = true;
      try {
        if (!corpo.cod_parceiro || !corpo.nome) throw new Error("Preencha o código do Sankhya e o nome.");
        if (novo) await chamar("/rest/v1/motoristas", { metodo: "POST", corpo, cab: { Prefer: "return=minimal" } });
        else { delete corpo.cod_parceiro; await chamar(`/rest/v1/motoristas?cod_parceiro=eq.${m.cod_parceiro}`, { metodo: "PATCH", corpo, cab: { Prefer: "return=minimal" } }); }
        aviso("Motorista salvo.");
        location.hash = "#/motorista/" + (novo ? corpo.cod_parceiro : m.cod_parceiro);
        if (!novo) rotear(true);
      } catch (e) {
        $("#erro-mot").textContent = /duplicate|23505/.test(e.message) ? "Já existe motorista com esse código do Sankhya." : e.message; $("#erro-mot").hidden = false;
      } finally { btn.disabled = false; }
    };
    $("#f-login").onsubmit = async ev => {
      ev.preventDefault();
      const f = Object.fromEntries(new FormData(ev.target).entries());
      const btn = ev.submitter || $("button[type=submit]", ev.target); btn.disabled = true; $("#erro-login").hidden = true;
      try {
        if (soDigitos(f.cpf).length !== 11) throw new Error("CPF precisa ter 11 dígitos.");
        if (String(f.senha || "").length < 6) throw new Error("A senha precisa ter pelo menos 6 caracteres.");
        await rpc("gestor_definir_login_motorista", { p_cod: m.cod_parceiro, p_cpf: soDigitos(f.cpf), p_senha: f.senha });
        aviso("Login do app pronto. Passe o CPF e a senha para o motorista."); rotear(true);
      } catch (e) { $("#erro-login").textContent = e.message; $("#erro-login").hidden = false; }
      finally { btn.disabled = false; }
    };
  }

  /* ---------- tela: fechamentos ---------- */
  const abertosFech = {};
  function calculoCurto(c, r) {
    if (!c || !c.componentes) return `<span class="muted">Sem cálculo.</span>`;
    const linhas = c.componentes.map(x => `<tr><td>${esc(x.item)}</td><td class="muted">${esc(x.detalhe || "")}</td><td class="num">${reais(x.valor)}</td></tr>`).join("");
    const pend = (c.pendencias || []).map(x => `<li>${esc(x)}</li>`).join("");
    const valAj = a => a.valor == null || a.tipo.startsWith("bonus") || a.tipo.startsWith("saida") ? "" : " · " + (a.tipo === "km" ? nf(a.valor) + " km" : reais(a.valor));
    const ajs = (c.ajustes || []).map(a => `<li>${esc(nomeAj(a.tipo))}${valAj(a)} · ${esc(a.motivo)} <span class="muted">(${esc(a.autor || "gestor")})</span></li>`).join("");
    return `<div style="display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start;padding:4px 0">
      <table class="t" style="max-width:560px;background:#fff"><thead><tr><th>${esc(c.regra || "")}${c.saida !== c.saida_auto ? " (saída ajustada)" : ""}</th><th>Cálculo</th><th class="num">Valor</th></tr></thead><tbody>${linhas || `<tr><td colspan="3" class="muted">Nenhum item.</td></tr>`}
        <tr><td><b>Calculado</b></td><td></td><td class="num"><b>${reais(c.calculado)}</b></td></tr>
        ${c.valor_combinado != null ? `<tr><td><b>Valor combinado</b></td><td class="muted">substitui o cálculo</td><td class="num"><b>${reais(c.valor_combinado)}</b></td></tr>` : ""}
        <tr><td><b>A pagar</b></td><td></td><td class="num"><b>${reais(c.total)}</b></td></tr></tbody></table>
      <div class="pequeno" style="min-width:240px;max-width:420px">
        <div>Veículo: <b>${esc(c.veiculo || "não cadastrado")}</b> · KM: <b>${kmCalc(c)}</b> · Peso carregado: <b>${kgFmt(c.peso_kg)}</b> · Lojas com adicional: <b>${c.lojas || 0}</b></div>
        <div class="muted">Tabela de preços de ${dataBR(c.precos_desde)} · <a href="#/precos">ver tabela</a></div>
        <div style="margin-top:8px">${bonusChave(c, r)}</div>
        ${pend ? `<div style="margin-top:8px" class="muted">Atenção</div><ul class="itens laranja">${pend}</ul>` : ""}
        ${ajs ? `<div style="margin-top:8px" class="muted">Ajustes manuais</div><ul class="itens">${ajs}</ul>` : ""}
        <div style="margin-top:8px"><a href="#/rota/${encodeURIComponent(r.id)}/fechamento">Abrir rota para lançar ajustes</a></div>
      </div></div>`;
  }
  let filtroFech = { periodo: "mes", motorista: "", regiao: "", situacao: "" };
  function intervalo(p) {
    const h = hoje(); const [a, m] = h.split("-").map(Number);
    if (p === "semana") { const d = new Date(h + "T12:00:00"); const dow = (d.getDay() + 6) % 7; return [isoSP(new Date(d.getTime() - dow * 864e5)), h]; }
    if (p === "mes") return [`${a}-${String(m).padStart(2, "0")}-01`, h];
    if (p === "mes_ant") { const am = m === 1 ? a - 1 : a, mm = m === 1 ? 12 : m - 1; const fim = new Date(Date.UTC(a, m - 1, 0)).toISOString().slice(0, 10); return [`${am}-${String(mm).padStart(2, "0")}-01`, fim]; }
    return [diasAtras(30), h];
  }
  async function telaFechamentos(el) {
    if (!silencioso) el.innerHTML = carregando("Fechamentos");
    const [de, ate] = intervalo(filtroFech.periodo);
    const [rotas, ents] = await Promise.all([rotasDesde(de, ate), entregasDesde(de, ate)]);
    let conc = rotas.filter(r => r.concluida_em);
    const mots = [...new Set(conc.map(r => r.motorista).filter(Boolean))].sort();
    const regs = [...new Set(conc.map(r => r.regiao).filter(Boolean))].sort();
    const sitDe = r => { const c = r.calculo; if (!c) return "sem"; if (c.valor_combinado != null || (c.ajustes || []).length) return "ajustado"; if (pendReais(c).length) return "pendencia"; return "ok"; };
    if (filtroFech.motorista) conc = conc.filter(r => r.motorista === filtroFech.motorista);
    if (filtroFech.regiao) conc = conc.filter(r => r.regiao === filtroFech.regiao);
    if (filtroFech.situacao) conc = conc.filter(r => sitDe(r) === filtroFech.situacao);
    const devPor = agrupar(ents.filter(e => ehDevolucao(e.situacao)), e => e.rota_id);
    const pProg = conc.reduce((s, r) => s + Number(r.peso_programado_kg || 0), 0), pEnt = conc.reduce((s, r) => s + Number(r.peso_entregue_kg || 0), 0);
    const comV = conc.filter(r => r.calculo), tot = comV.reduce((s, r) => s + Number(r.calculo.total || 0), 0), pV = comV.reduce((s, r) => s + Number(r.peso_entregue_kg || 0), 0);
    const nPend = conc.filter(r => sitDe(r) === "pendencia").length;
    const chipS = { ok: '<span class="chip c-verde">Calculado</span>', ajustado: '<span class="chip c-azul">Ajustado</span>', pendencia: '<span class="chip c-laranja">Conferir</span>', sem: '<span class="chip c-cinza">Sem cálculo</span>' };
    cache.fech = conc;
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Fechamentos</div><h1>Fechamentos</h1><p class="sub">Rotas concluídas de ${dataBR(de)} a ${dataBR(ate)} e o valor de cada uma, calculado pelas regras de precificação</p></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn2" href="#/precos">Tabela de preços</a><button class="btn2" type="button" id="exportar">Exportar planilha (CSV)</button></div></div>
      <form class="cartao pad filtros" id="f-fech">
        <label>Período<select name="periodo">${opcoes([["semana", "Semana atual"], ["mes", "Mês atual"], ["mes_ant", "Mês anterior"], ["30", "Últimos 30 dias"]], filtroFech.periodo)}</select></label>
        <label>Motorista<select name="motorista">${opcoes([["", "Todos"], ...mots.map(m => [m, m])], filtroFech.motorista)}</select></label>
        <label>Região<select name="regiao">${opcoes([["", "Todas"], ...regs.map(m => [m, m])], filtroFech.regiao)}</select></label>
        <label>Situação<select name="situacao">${opcoes([["", "Todas"], ["ok", "Calculado"], ["pendencia", "Conferir"], ["ajustado", "Ajustado"]], filtroFech.situacao)}</select></label>
      </form>
      <div class="kpis">${kpi("Rotas concluídas", conc.length, nPend ? `${nPend} para conferir` : "")}${kpi("Kg entregue", kgFmt(pEnt), pct(pEnt, pProg) + " do programado")}
        ${kpi("Valor total das rotas", comV.length ? reais(tot) : "R$ —", "")}${kpi("Valor pago por kg entregue", pV ? reais(tot / pV) : "R$ —", "")}</div>
      <div class="cartao">${conc.length ? `<div class="rolagem"><table class="t" style="min-width:1280px"><thead><tr><th>OC</th><th>Data</th><th>Motorista</th><th>Região</th><th>Regra</th><th class="num">Entregas</th><th class="num">Kg carregado</th><th class="num">Kg entregue</th><th class="num">KM</th><th>Bônus</th><th class="num">Pedágio / descarga</th><th class="num">Calculado</th><th class="num">A pagar</th><th class="num">R$/kg</th><th>Situação</th></tr></thead><tbody>
        ${conc.map(r => { const c = r.calculo || {}; const s = sitDe(r); const pend = pendReais(c);
          return `<tr class="clicavel" data-rota="${esc(r.id)}"><td><a class="oc" href="#/rota/${encodeURIComponent(r.id)}/fechamento">${r.ordemcarga}</a></td><td>${dataBR(r.data_inicio)}</td><td>${esc(r.motorista || "")}</td><td>${esc(r.regiao || "—")}</td><td>${esc(c.regra || "—")}</td>
            <td class="num">${r.qtd_encerradas}/${r.qtd_documentos}${(devPor[r.id] || []).length ? ` <span class="pequeno laranja">${(devPor[r.id] || []).length} dev.</span>` : ""}</td><td class="num">${kgFmt(c.peso_kg)}</td><td class="num">${kgFmt(r.peso_entregue_kg)} <span class="pequeno muted">${pct(r.peso_entregue_kg, r.peso_programado_kg)}</span></td>
            <td class="num">${r.calculo ? kmCalc(c) : "—"}</td><td>${c.classe === "FIOR" ? (c.bonus ? "Sim" : "Não") : "—"}</td><td class="num"><input aria-label="Pedágio ou descarga da rota ${r.ordemcarga}" data-perm="fechamento" data-pedagio="${esc(r.id)}" inputmode="decimal" placeholder="0,00" style="width:90px" value="${r.pedagio_descarga != null ? nf(r.pedagio_descarga, 2) : ""}"></td><td class="num">${reais(c.calculado)}</td><td class="num"><b>${reais(c.total)}</b>${c.valor_combinado != null ? '<div class="pequeno muted">combinado</div>' : ""}<div><button type="button" class="lnk pequeno" data-calc="${esc(r.id)}">Ver cálculo</button></div></td>
            <td class="num">${c.total != null && Number(r.peso_entregue_kg) ? reais(c.total / r.peso_entregue_kg) : "—"}</td><td title="${esc(pend.join(" "))}">${chipS[s]}</td></tr>
            <tr class="calc-linha" data-calc-de="${esc(r.id)}" hidden><td colspan="15" style="background:#F7F8FA">${calculoCurto(c, r)}</td></tr>`; }).join("")}
      </tbody></table></div>` : `<div class="vazio">Nenhuma rota concluída nesse período.</div>`}</div>
      <p class="pequeno muted">O valor é calculado quando o motorista conclui a rota, com a tabela de preços vigente na data da rota. Clique na rota para ver o extrato e lançar ajustes (valor combinado, acréscimo, desconto, bônus, KM, diária ou recarga). O pedágio / descarga pode ser digitado direto na tabela. O adicional logística por loja vem do campo AD_TICKERAD do cliente no Sankhya.</p>`;
    $$("#f-fech select").forEach(s => s.onchange = () => { filtroFech = Object.fromEntries(new FormData($("#f-fech")).entries()); rotear(true); });
    $$("input[data-pedagio]", el).forEach(inp => inp.onchange = () => salvarPedagio(inp));
    ligarBonus(el);
    const abrir = (b, sim) => { const l = $(`tr[data-calc-de="${CSS.escape(b.dataset.calc)}"]`, el); l.hidden = !sim; b.textContent = sim ? "Fechar" : "Ver cálculo"; abertosFech[b.dataset.calc] = sim; };
    $$("button[data-calc]", el).forEach(b => { b.onclick = () => abrir(b, b.textContent !== "Fechar"); if (abertosFech[b.dataset.calc]) abrir(b, true); });
    $$("tr[data-rota]", el).forEach(tr => tr.onclick = ev => { if (ev.target.closest("a, input, button")) return; location.hash = "#/rota/" + encodeURIComponent(tr.dataset.rota) + "/fechamento"; });
    $("#exportar").onclick = () => exportarCSV(cache.fech, devPor);
  }
  function exportarCSV(rotas, devPor) {
    const cab = ["OC", "Data", "Motorista", "Região", "Regra", "Saída", "Entregas", "Encerradas", "Kg carregado", "Kg entregue", "Devoluções", "KM", "Diária", "Peso (R$)", "KM (R$)", "Bônus de conclusão (R$)", "Adicional logística (R$)", "Pedágio/descarga (R$)", "Acréscimo (R$)", "Desconto (R$)", "Calculado", "Valor combinado", "A pagar", "Ajustes"];
    const n2 = x => x == null || x === "" ? "" : String(Number(x).toFixed(2)).replace(".", ",");
    const linhas = rotas.map(r => {
      const c = r.calculo || {}; const it = nome => (c.componentes || []).filter(x => x.item.startsWith(nome)).reduce((s, x) => s + Number(x.valor), 0) || "";
      return [r.ordemcarga, dataBR(r.data_inicio), r.motorista || "", r.regiao || "", c.regra || "", c.saida === "diaria" ? "Diária" : c.saida ? "Recarga" : "", r.qtd_documentos, r.qtd_encerradas, n2(c.peso_kg), n2(r.peso_entregue_kg), (devPor[r.id] || []).length, c.km_fonte === "sem" ? "" : n2(c.km),
        n2(it("Diária")), n2(it("Peso")), n2(it("KM")), n2(it("Bônus")), n2(it("Adicional")), n2(it("Pedágio")), n2(it("Acréscimo")), n2(it("Desconto")), n2(c.calculado), n2(c.valor_combinado), n2(c.total),
        (c.ajustes || []).map(a => nomeAj(a.tipo) + (a.valor != null ? " " + a.valor : "") + ": " + a.motivo).join(" | ")];
    });
    const csv = "\ufeff" + [cab, ...linhas].map(l => l.map(c => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `fechamento-${hoje()}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------- tela: tabela de preços ---------- */
  const CAMPOS_PRECO = [
    ["fior_diaria", "Diária", "R$", "Paga na 1ª saída do dia (diária)."],
    ["fior_franquia_km", "Franquia de KM", "km", "KM incluído na diária; acima disso paga KM excedente."],
    ["fior_km", "KM excedente", "R$/km", "Por km rodado acima da franquia."],
    ["recarga_kg", "Peso na recarga", "R$/kg", "Por kg carregado nas saídas seguintes do dia (sem diária)."],
    ["bonus", "Bônus de conclusão de rota", "R$", "Quando a rota é 100% entregue (nenhuma nota de venda devolvida)."],
    ["hr_kg", "Peso (BH / região)", "R$/kg", "Por kg carregado quando a rota não é viagem."],
    ["hr_viagem_km", "Viagem a partir de", "km", "Acima desse KM a rota é paga como viagem."],
    ["hr_km", "KM na viagem", "R$/km", "Sobre o KM inteiro rodado, sem franquia, no lugar do peso."],
    ["loja", "Adicional logística por loja", "R$", "Por entrega feita em cliente com AD_TICKERAD = S. Vale para todos os veículos."]
  ];
  async function telaPrecos(el) {
    if (!silencioso) el.innerHTML = carregando("Tabela de preços");
    const tabs = await chamar("/rest/v1/precos_rota?select=*&order=vigente_desde.desc");
    const h = hoje();
    const atual = tabs.find(t => t.vigente_desde <= h) || tabs[tabs.length - 1] || {};
    const campo = c => `<label>${esc(c[1])} <span class="pequeno muted">(${c[2]})</span><input name="${c[0]}" inputmode="decimal" required value="${atual[c[0]] != null ? nf(atual[c[0]], c[2].startsWith("R$") ? 2 : 0, 2) : ""}"><span class="pequeno muted" style="font-weight:400">${esc(c[3])}</span></label>`;
    const grupo = (tit, chaves, extra) => `<section class="cartao secao"><h2>${tit}</h2>${extra || ""}<div class="grade-form">${CAMPOS_PRECO.filter(c => chaves.includes(c[0])).map(campo).join("")}</div></section>`;
    el.innerHTML = `
      <a class="voltar" href="#/fechamentos">‹ Voltar para fechamentos</a>
      <div class="topo"><div><div class="kicker">Fechamentos</div><h1>Tabela de preços</h1><p class="sub">Regras e valores usados no cálculo de cada rota. Em vigor hoje: tabela de ${dataBR(atual.vigente_desde)}${atual.alterado_por ? ", salva por " + esc(atual.alterado_por) : ""}.</p></div></div>
      <form id="f-precos" data-perm="precos" style="display:flex;flex-direction:column;gap:16px;max-width:980px">
        ${grupo("Fiorino", ["fior_diaria", "fior_franquia_km", "fior_km", "recarga_kg", "bonus"], `<p class="sub">1ª ordem de carga do motorista no dia = <b>diária</b>: diária + KM excedente + bônus. Saídas seguintes = <b>recarga</b>: kg carregado × valor + KM excedente + bônus.</p>`)}
        ${grupo("HR, 3/4, VUC e Toco", ["hr_kg", "hr_viagem_km", "hr_km"], `<p class="sub">Sem diária e sem bônus. Em BH / região paga o peso carregado; em viagem paga o KM inteiro rodado (no lugar do peso).</p>`)}
        ${grupo("Todos os veículos", ["loja"], `<p class="sub">Pedágio / descarga é digitado em cada rota no Fechamentos e somado ao valor.</p>`)}
        <section class="cartao secao"><h2>Bônus de conclusão de rota</h2><div class="grade-form">
          <label class="largo">TOPs que não tiram o bônus <span class="pequeno muted">(separadas por vírgula)</span><input name="tops" value="${esc((atual.tops_nao_venda || []).join(", "))}"><span class="pequeno muted" style="font-weight:400">Pedidos (troca, bonificação, reposição) já não contam. Aqui entram notas que também não devem tirar o bônus, como bonificação com nota (601).</span></label>
        </div></section>
        <section class="cartao secao" data-perm="precos" data-ocultar><h2>Salvar</h2><div class="grade-form">
          <label>Vale a partir de *<input name="vigente_desde" type="date" required value="${h}"></label>
          <label class="largo">Observação<input name="observacao" placeholder="Ex.: reajuste combinado com os motoristas"></label>
          <label class="largo" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="recalcular" style="width:auto"> Recalcular rotas já concluídas a partir dessa data</label>
        </div>
        <p class="sub">Cada rota usa a tabela em vigor na data dela. Sem marcar a opção acima, rotas já concluídas mantêm o valor que já tinham; as próximas usam a nova tabela. Ajustes manuais das rotas são mantidos.</p>
        <div><button class="btn" type="submit">Salvar tabela de preços</button></div></section>
      </form>
      <div class="cartao" style="max-width:980px;margin-top:16px"><div class="cartao-cab"><h2>Histórico</h2></div><div class="rolagem"><table class="t" style="min-width:900px"><thead><tr><th>Desde</th>${CAMPOS_PRECO.map(c => `<th class="num">${esc(c[1])}</th>`).join("")}<th>Salva por</th></tr></thead><tbody>
        ${tabs.map(t => `<tr><td>${dataBR(t.vigente_desde)}${t === atual ? ' <span class="chip c-verde">em vigor</span>' : t.vigente_desde > h ? ' <span class="chip c-azul">futura</span>' : ""}</td>${CAMPOS_PRECO.map(c => `<td class="num">${nf(t[c[0]], 0, 2)}</td>`).join("")}<td>${esc(t.alterado_por || "—")}${t.observacao ? `<div class="pequeno muted">${esc(t.observacao)}</div>` : ""}</td></tr>`).join("")}
      </tbody></table></div></div>`;
    $("#f-precos").onsubmit = async ev => {
      ev.preventDefault();
      const f = ev.target; const p = { vigente_desde: f.vigente_desde.value, observacao: f.observacao.value };
      for (const c of CAMPOS_PRECO) { const v = numBR(f[c[0]].value); if (v == null || isNaN(v) || v < 0) { aviso("Valor inválido em " + c[1] + "."); return; } p[c[0]] = v; }
      const tops = f.tops.value.split(/[,;\s]+/).filter(Boolean);
      if (tops.some(t => !/^\d+$/.test(t))) { aviso("TOPs: use só números separados por vírgula."); return; }
      p.tops_nao_venda = tops.map(Number);
      const btn = $("button[type=submit]", f); btn.disabled = true;
      try {
        const r = await rpc("gestor_salvar_precos", { p, p_recalcular: f.recalcular.checked });
        aviso(`Tabela salva, vale a partir de ${dataBR(r.vigente_desde)}.` + (f.recalcular.checked ? ` ${r.recalculadas} ${r.recalculadas === 1 ? "rota recalculada" : "rotas recalculadas"}.` : ""), 6000);
        rotear(true);
      } catch (e) { aviso("Não salvou: " + e.message); btn.disabled = false; }
    };
  }

  /* ---------- tela: usuários do painel (só administrador) ---------- */
  const PERFIS = {
    administrador: ["Administrador", "Tudo: inclui e exclui usuários, exclui rotas e altera a tabela de preços."],
    logistica: ["Logística", "Todas as telas menos Usuários. Cadastra motoristas e faz qualquer edição, menos excluir rotas e alterar a tabela de preços."],
    financeiro: ["Financeiro", "Só visualiza, mas edita os fechamentos, o valor da rota e a tabela de preços."],
    comercial: ["Comercial", "Só visualiza. Não edita nada."]
  };
  const fmtCPF = c => { const d = soDigitos(c); return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : esc(c || ""); };
  async function telaUsuarios(el) {
    if (!pode("admin")) { el.innerHTML = `<div class="cartao pad">Só administradores acessam esta tela.</div>`; return; }
    if (!silencioso) el.innerHTML = carregando("Usuários");
    const us = await todos("/rest/v1/gestores?select=usuario_id,nome,sobrenome,cpf,email,perfil,ativo,criado_em&order=nome.asc");
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Usuários</div><h1>Usuários do painel</h1><p class="sub">Quem acessa o painel e o que cada um pode fazer</p></div>
        <a class="btn" href="#/usuario/novo">+ Novo usuário</a></div>
      <div class="cartao">${us.length ? `<div class="rolagem"><table class="t" style="min-width:760px"><thead><tr><th>Nome</th><th>CPF</th><th>Perfil</th><th>Situação</th><th>Desde</th></tr></thead><tbody>
        ${us.map(u => `<tr class="clicavel" data-usuario="${esc(u.usuario_id)}"><td><a class="oc" href="#/usuario/${esc(u.usuario_id)}">${esc([u.nome, u.sobrenome].filter(Boolean).join(" "))}</a>${u.usuario_id === sessao.uid ? ' <span class="pequeno muted">(você)</span>' : ""}</td><td>${u.cpf ? fmtCPF(u.cpf) : `<span class="laranja">sem CPF</span> <span class="pequeno muted">entra com ${esc(u.email || "")}</span>`}</td>
          <td><span class="chip ${u.perfil === "administrador" ? "c-azul" : "c-cinza"}">${esc((PERFIS[u.perfil] || [u.perfil])[0])}</span></td><td>${u.ativo ? '<span class="chip c-verde">Ativo</span>' : '<span class="chip c-cinza">Inativo</span>'}</td><td>${dataBR(u.criado_em)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="vazio">Nenhum usuário.</div>`}</div>
      <div class="cartao pad" style="margin-top:16px"><h2>Perfis</h2><ul class="itens">${Object.values(PERFIS).map(p => `<li><b>${p[0]}:</b> ${p[1]}</li>`).join("")}</ul></div>`;
    $$("tr[data-usuario]", el).forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = "#/usuario/" + tr.dataset.usuario; });
  }
  async function telaUsuario(el, id) {
    if (!pode("admin")) { el.innerHTML = `<div class="cartao pad">Só administradores acessam esta tela.</div>`; return; }
    const novo = id === "novo";
    let u = { nome: "", sobrenome: "", cpf: "", perfil: "logistica", ativo: true };
    if (!novo) {
      const r = await chamar(`/rest/v1/gestores?select=usuario_id,nome,sobrenome,cpf,email,perfil,ativo&usuario_id=eq.${encodeURIComponent(id)}`);
      if (!r || !r[0]) { el.innerHTML = `<a class="voltar" href="#/usuarios">‹ Voltar para usuários</a><div class="cartao pad">Usuário não encontrado.</div>`; return; }
      u = r[0];
    }
    const eu = u.usuario_id === sessao.uid;
    el.innerHTML = `
      <a class="voltar" href="#/usuarios">‹ Voltar para usuários</a>
      <div class="topo"><div><div class="kicker">Usuários</div><h1>${novo ? "Novo usuário" : esc([u.nome, u.sobrenome].filter(Boolean).join(" "))}</h1><p class="sub">${novo ? "O usuário entra no painel com o CPF e a senha cadastrados aqui." : u.cpf ? "Entra no painel com o CPF " + fmtCPF(u.cpf) + "." : "Ainda entra com o e-mail " + esc(u.email || "") + ". Ao salvar um CPF, passa a entrar com o CPF."}</p></div></div>
      <form id="f-usuario" style="display:flex;flex-direction:column;gap:16px;max-width:820px">
        <section class="cartao secao"><h2>Dados</h2><div class="grade-form">
          <label>Nome *<input name="nome" required value="${esc(u.nome || "")}"></label>
          <label>Sobrenome<input name="sobrenome" value="${esc(u.sobrenome || "")}"></label>
          <label>CPF *<input name="cpf" required inputmode="numeric" value="${u.cpf ? fmtCPF(u.cpf) : ""}" placeholder="000.000.000-00"></label>
          <label>${novo ? "Senha *" : "Nova senha"} <span class="pequeno muted">(mín. 8)</span><input name="senha" type="password" autocomplete="new-password" ${novo ? "required" : ""} placeholder="${novo ? "" : "deixe em branco para manter"}"></label>
          <label>Perfil *<select name="perfil">${opcoes(Object.entries(PERFIS).map(([k, p]) => [k, p[0]]), u.perfil)}</select></label>
          <label>Situação<select name="ativo">${opcoes([["true", "Ativo"], ["false", "Inativo (não entra)"]], String(u.ativo))}</select></label>
        </div><p class="sub" id="perfil-desc"></p></section>
        <div class="acoes" style="display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap">
          <div>${!novo && !eu ? `<button class="btn2" type="button" id="excluir-usuario" style="color:#A33A06">Excluir usuário</button>` : ""}</div>
          <div style="display:flex;gap:8px"><a class="btn2" href="#/usuarios">Cancelar</a><button class="btn" type="submit">Salvar usuário</button></div></div>
      </form>`;
    const f = $("#f-usuario");
    const desc = () => { $("#perfil-desc").textContent = (PERFIS[f.perfil.value] || ["", ""])[1]; };
    f.perfil.onchange = desc; desc();
    f.onsubmit = async ev => {
      ev.preventDefault();
      const cpf = soDigitos(f.cpf.value);
      if (cpf.length !== 11) { aviso("CPF deve ter 11 números."); return; }
      if (f.senha.value && f.senha.value.length < 8) { aviso("A senha precisa ter pelo menos 8 caracteres."); return; }
      const btn = $("button[type=submit]", f); btn.disabled = true;
      try {
        await rpc("admin_salvar_usuario", { p_id: novo ? null : u.usuario_id, p_nome: f.nome.value, p_sobrenome: f.sobrenome.value, p_cpf: cpf, p_perfil: f.perfil.value, p_ativo: f.ativo.value === "true", p_senha: f.senha.value || null });
        aviso("Usuário salvo.");
        if (eu) await carregarPerfil();
        location.hash = "#/usuarios";
      } catch (e) { aviso("Não salvou: " + e.message, 6000); btn.disabled = false; }
    };
    const ex = $("#excluir-usuario");
    if (ex) ex.onclick = async () => {
      if (!window.confirm(`Excluir o usuário ${[u.nome, u.sobrenome].filter(Boolean).join(" ")}? Ele perde o acesso ao painel. Não dá para desfazer.`)) return;
      ex.disabled = true;
      try { await rpc("admin_excluir_usuario", { p_id: u.usuario_id }); aviso("Usuário excluído."); location.hash = "#/usuarios"; }
      catch (e) { aviso("Não excluiu: " + e.message, 6000); ex.disabled = false; }
    };
  }

  /* ---------- perfil e permissões ---------- */
  const PODE = { operacao: ["administrador", "logistica"], fechamento: ["administrador", "logistica", "financeiro"], precos: ["administrador", "financeiro"], admin: ["administrador"] };
  const pode = acao => !!(sessao && PODE[acao] && PODE[acao].includes(sessao.perfil));
  async function carregarPerfil() {
    const r = await chamar("/rest/v1/rpc/meu_perfil", { metodo: "POST", corpo: {} });
    let eu = null;
    try { const tok = JSON.parse(atob(sessao.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); sessao.uid = tok.sub; } catch (e) { }
    if (sessao.uid) { const g = await chamar(`/rest/v1/gestores?select=nome,sobrenome,perfil&usuario_id=eq.${sessao.uid}`); eu = g && g[0]; }
    sessao.perfil = r || "comercial";
    sessao.nome = eu ? [eu.nome, eu.sobrenome].filter(Boolean).join(" ") : sessao.email;
    ls.set("painel_sessao", sessao);
    mostrarQuem();
  }
  function mostrarQuem() {
    $("#quem").textContent = sessao ? `${sessao.nome || sessao.email || ""} · ${(PERFIS[sessao.perfil] || [""])[0]}` : "";
    const lk = $('.menu a[data-menu="usuarios"]'); if (lk) lk.hidden = !pode("admin");
  }
  // desliga ou esconde o que o perfil não pode editar (marcado com data-perm)
  function aplicarPermissoes(raiz) {
    $$("[data-perm]", raiz).forEach(n => {
      if (pode(n.dataset.perm)) return;
      if ("ocultar" in n.dataset) { n.hidden = true; return; }
      const alvos = n.matches("input,select,button,textarea") ? [n] : $$("input,select,button,textarea", n);
      alvos.forEach(x => { x.disabled = true; });
      n.classList.add("so-leitura");
    });
  }

  /* ---------- tela: devoluções (produtos que voltam para a fábrica) ---------- */
  const SIT_DEV = { devolvida_total: "Total", devolvida_parcial: "Parcial", aguardando_nota: "Troca de nota", substituida: "Troca de nota" };
  let filtroDev = { de: "", ate: "", motorista: "", busca: "" };
  async function itensDevolvidos(de, ate) {
    // de/ate = datas (AAAA-MM-DD) do encerramento, no fuso de SP
    const ini = new Date(de + "T00:00:00-03:00").toISOString();
    const fim = new Date(new Date(ate + "T00:00:00-03:00").getTime() + 864e5).toISOString();
    const linhas = await todos(`/rest/v1/itens?select=nunota,sequencia,codprod,produto,qtd,unidade,qtd_padrao,pacotes_por_caixa,peso_kg,qtd_devolvida,entregas!inner(nunota,numnota,tipo,situacao,cliente,cod_cliente,cidade,encerrada_em,motivo_devolucao,rota_id,rotas!inner(id,ordemcarga,motorista,cod_motorista,data_inicio))&qtd_devolvida=gt.0&entregas.encerrada_em=gte.${encodeURIComponent(ini)}&entregas.encerrada_em=lt.${encodeURIComponent(fim)}&order=nunota.asc,sequencia.asc`);
    return linhas.map(i => {
      const e = i.entregas || {}, r = e.rotas || {};
      const peso = Number(i.qtd) > 0 ? Number(i.peso_kg || 0) * Number(i.qtd_devolvida) / Number(i.qtd) : 0;
      return { data: isoSP(new Date(e.encerrada_em)), quando: e.encerrada_em, rota: r.id || e.rota_id, oc: r.ordemcarga, motorista: r.motorista || "", nunota: i.nunota, doc: docNome(e), numnota: e.numnota, cliente: e.cliente || "", cidade: e.cidade || "",
        tipo: SIT_DEV[e.situacao] || e.situacao, motivo: e.motivo_devolucao || "", codprod: i.codprod, produto: nomeItem(i), qtd: Number(i.qtd_devolvida), unidade: i.unidade || "", pct: (pctPorUn(i) || 0) * Number(i.qtd_devolvida), peso };
    });
  }
  async function telaDevolucoes(el) {
    if (!silencioso) el.innerHTML = carregando("Devoluções");
    if (!filtroDev.de) { filtroDev.de = diasAtras(7); filtroDev.ate = hoje(); }
    let lista = await itensDevolvidos(filtroDev.de, filtroDev.ate);
    const mots = [...new Set(lista.map(l => l.motorista).filter(Boolean))].sort();
    const f = filtroDev;
    if (f.motorista) lista = lista.filter(l => l.motorista === f.motorista);
    if (f.busca) {
      const termos = norm(f.busca).split(/\s+/).filter(Boolean);
      lista = lista.filter(l => { const txt = norm([l.oc, l.numnota, l.nunota, l.cliente, l.cidade, l.produto, l.codprod].join(" ")); return termos.every(t => txt.includes(t)); });
    }
    lista.sort((a, b) => (b.data || "").localeCompare(a.data || "") || (a.oc - b.oc) || a.cliente.localeCompare(b.cliente));
    const docs = new Set(lista.map(l => l.nunota));
    const pesoT = lista.reduce((s, l) => s + l.peso, 0);
    const porProd = Object.values(lista.reduce((o, l) => { const k = l.produto + "|" + l.unidade; (o[k] = o[k] || { produto: l.produto, unidade: l.unidade, qtd: 0, pct: 0, peso: 0, n: 0 }); o[k].qtd += l.qtd; o[k].pct += l.pct; o[k].peso += l.peso; o[k].n++; return o; }, {})).sort((a, b) => b.peso - a.peso);
    const qtdFmt = (q, u, pct) => { const kg = String(u).toUpperCase() === "KG"; return (kg ? nf(q, 0, 3) + " kg" : nf(q, 0, 2) + " " + esc(u)) + (pct ? ` <span class="pequeno muted">(${nf(pct, 0, 1)} pct)</span>` : ""); };
    cache.dev = lista;
    el.innerHTML = `
      <div class="topo"><div><div class="kicker">Devoluções</div><h1>Devoluções</h1><p class="sub">Produtos que voltam para a fábrica: devoluções totais, parciais e trocas de nota, pela data em que o motorista registrou</p></div></div>
      <form class="cartao pad filtros" id="f-dev">
        <label>De<input type="date" name="de" value="${esc(f.de)}"></label>
        <label>Até<input type="date" name="ate" value="${esc(f.ate)}"></label>
        <label>Motorista<select name="motorista">${opcoes([["", "Todos"], ...mots.map(m => [m, m])], f.motorista)}</select></label>
        <label class="largo" style="flex:1;min-width:260px">Buscar<input name="busca" value="${esc(f.busca || "")}" placeholder="Ordem de carga, nº da nota, cliente ou item"></label>
        <button class="btn" type="submit">Filtrar</button>
      </form>
      <div class="cartao pad" style="display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:16px">
        <div style="flex:1;min-width:220px"><h2 style="margin:0">Relatório em Excel</h2><p class="sub" style="margin:4px 0 0">Devoluções de um dia: ordem de carga, motorista, cliente, item, quantidade e peso.</p></div>
        <label style="flex:none">Data das devoluções<input type="date" id="dev-data" style="width:180px" value="${esc(f.ate || hoje())}"></label>
        <button class="btn" type="button" id="dev-excel">Gerar Excel</button>
      </div>
      <div class="kpis">${kpi("Documentos com devolução", docs.size)}${kpi("Itens devolvidos", lista.length)}${kpi("Peso devolvido", kgFmt(pesoT))}${kpi("Clientes", new Set(lista.map(l => l.cliente)).size)}</div>
      <div>
        <div class="cartao" style="margin-bottom:16px"><div class="cartao-cab"><h2>Itens devolvidos</h2><span class="pequeno muted">${dataBR(f.de)} a ${dataBR(f.ate)}</span></div>
          ${lista.length ? `<div class="rolagem"><table class="t" style="min-width:1050px"><thead><tr><th>Data</th><th>OC</th><th>Motorista</th><th>Nota</th><th>Cliente</th><th>Tipo</th><th>Item</th><th class="num">Quantidade</th><th class="num">Peso</th></tr></thead><tbody>
          ${lista.map(l => `<tr class="clicavel" data-ir="#/rota/${encodeURIComponent(l.rota)}/entrega/${l.nunota}"><td>${dataBR(l.data)}</td><td><a class="oc" href="#/rota/${encodeURIComponent(l.rota)}">${l.oc}</a></td><td>${esc(l.motorista)}</td><td>${esc(l.doc)}</td><td><b>${esc(l.cliente)}</b><div class="pequeno muted">${esc(l.cidade)}</div></td><td><span class="chip ${l.tipo === "Total" ? "c-laranja" : "c-cinza"}">${esc(l.tipo)}</span>${l.motivo ? `<div class="pequeno muted">${esc(l.motivo)}</div>` : ""}</td><td>${esc(l.produto)}</td><td class="num">${qtdFmt(l.qtd, l.unidade, l.pct)}</td><td class="num">${nf(l.peso, 1, 1)} kg</td></tr>`).join("")}
          </tbody></table></div>` : `<div class="vazio">Nenhuma devolução com esses filtros.</div>`}
        </div>
        <div class="cartao" style="max-width:760px"><div class="cartao-cab"><h2>Resumo por produto</h2><span class="pequeno muted">o que volta</span></div>
          ${porProd.length ? `<table class="t"><thead><tr><th>Produto</th><th class="num">Qtd</th><th class="num">Peso</th></tr></thead><tbody>${porProd.map(p => `<tr><td>${esc(p.produto)}</td><td class="num">${qtdFmt(p.qtd, p.unidade, p.pct)}</td><td class="num">${nf(p.peso, 1, 1)} kg</td></tr>`).join("")}
            <tr><td><b>Total</b></td><td></td><td class="num"><b>${nf(pesoT, 1, 1)} kg</b></td></tr></tbody></table>` : `<div class="vazio">—</div>`}
        </div>
      </div>`;
    $("#f-dev").onsubmit = ev => { ev.preventDefault(); filtroDev = Object.fromEntries(new FormData(ev.target).entries()); if (filtroDev.ate < filtroDev.de) filtroDev.ate = filtroDev.de; rotear(true); };
    $$("#f-dev select").forEach(s => s.onchange = () => $("#f-dev").requestSubmit());
    $$("tr[data-ir]", el).forEach(tr => tr.onclick = ev => { if (ev.target.closest("a")) return; location.hash = tr.dataset.ir; });
    $("#dev-excel").onclick = async () => {
      const dia = $("#dev-data").value; if (!dia) { aviso("Escolha a data das devoluções."); return; }
      const b = $("#dev-excel"); b.disabled = true;
      try {
        const ls2 = (await itensDevolvidos(dia, dia)).sort((a, c) => (a.oc - c.oc) || a.cliente.localeCompare(c.cliente) || a.produto.localeCompare(c.produto));
        if (!ls2.length) { aviso("Nenhuma devolução registrada em " + dataBR(dia) + "."); return; }
        const r3 = n => Math.round(n * 1000) / 1000;
        const linhas = [["Ordem de carga", "Motorista", "Cliente", "Nota", "Item", "Quantidade", "Unidade", "Pacotes", "Peso (kg)"]]
          .concat(ls2.map(l => [l.oc, l.motorista, l.cliente, l.doc, l.produto, r3(l.qtd), l.unidade, l.pct ? r3(l.pct) : "", r3(l.peso)]))
          .concat([["Total", "", "", "", "", "", "", "", r3(ls2.reduce((s, l) => s + l.peso, 0))]]);
        const blob = gerarXlsx("Devoluções " + dataBR(dia).replace(/\//g, "-"), linhas, { larguras: [15, 32, 36, 14, 40, 12, 10, 10, 12], formatos: ["0", "", "", "", "", "0.000", "", "0.000", "0.000"], negritoUltima: true });
        const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `devolucoes-${dia}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      } catch (e) { aviso("Não gerou a planilha: " + e.message); }
      finally { b.disabled = false; }
    };
  }

  /* ---------- navegação ---------- */
  let timer = null, rodando = 0, silencioso = false;
  function agendar() {
    timer = setTimeout(() => {
      const f = $("#f-ajuste");
      const foco = document.activeElement && document.activeElement.matches("#tela input, #tela select");
      if (foco || (f && (f.motivo.value || f.valor.value))) { agendar(); return; }
      rotear(true);
    }, ATUALIZAR_MS);
  }
  async function rotear(manterRolagem) {
    clearTimeout(timer);
    if (!sessao) { mostrarLogin(); return; }
    const h = location.hash.replace(/^#\/?/, "") || "painel";
    const [pag, arg] = h.split("/").map(decodeURIComponent);
    const menu = { painel: "painel", rotas: "rotas", rota: "rotas", motoristas: "motoristas", motorista: "motoristas", fechamentos: "fechamentos", precos: "fechamentos", alertas: "alertas", usuarios: "usuarios", usuario: "usuarios", devolucoes: "devolucoes" }[pag] || "painel";
    $$(".menu a").forEach(a => a.classList.toggle("ativo", a.dataset.menu === menu));
    if (pag !== "rota" && gaveta) fecharGaveta();
    const el = $("#tela"); const y = window.scrollY; const vez = ++rodando;
    silencioso = manterRolagem === true && !!el.firstElementChild; // atualização: troca o conteúdo sem mostrar "Carregando"
    const tela = { painel: telaPainel, rotas: telaRotas, rota: telaRota, motoristas: telaMotoristas, motorista: telaMotorista, fechamentos: telaFechamentos, precos: telaPrecos, alertas: telaAlertas, usuarios: telaUsuarios, usuario: telaUsuario, devolucoes: telaDevolucoes }[pag] || telaPainel;
    try { await tela(el, arg); if (vez === rodando) aplicarPermissoes(el); }
    catch (e) { if (vez === rodando && sessao) el.innerHTML = erroTela(e); }
    if (manterRolagem === true) window.scrollTo(0, y); else window.scrollTo(0, 0);
    if (vez === rodando && (pag === "painel" || pag === "" || pag === "rota" || pag === "alertas")) agendar();
  }
  function mostrarLogin() { $("#app").hidden = true; $("#login").hidden = false; }
  function mostrarApp() { $("#login").hidden = true; $("#app").hidden = false; mostrarQuem(); }

  $("#form-login").onsubmit = async ev => {
    ev.preventDefault();
    const f = new FormData(ev.target); const btn = ev.submitter || $("button[type=submit]", ev.target); btn.disabled = true; $("#login-erro").hidden = true;
    try { await entrar(f.get("email"), f.get("senha")); mostrarApp(); rotear(); vigiar(); }
    catch (e) { $("#login-erro").textContent = e.message; $("#login-erro").hidden = false; }
    finally { btn.disabled = false; }
  };
  $("#sair").onclick = () => sair();
  $("#foto-fechar").onclick = () => { $("#foto").hidden = true; $("#foto-img").src = ""; };
  $("#foto").onclick = ev => { if (ev.target.id === "foto") $("#foto-fechar").click(); };
  window.addEventListener("hashchange", () => rotear());
  document.addEventListener("keydown", ev => { if (ev.key === "Escape") { if (!$("#foto").hidden) $("#foto-fechar").click(); else if (gaveta) fecharGaveta(); } });
  $("#gaveta-fundo").onclick = () => fecharGaveta();
  if (sessao) { mostrarApp(); carregarPerfil().catch(() => { }).then(() => { rotear(); vigiar(); }); } else mostrarLogin();
})();
