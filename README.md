# Entregas Seu Ninico — app do motorista

App web (PWA) que o motorista instala pelo navegador do celular: rotas do dia, baixa com foto do canhoto,
devoluções e tentativas de entrega. Funciona sem sinal e envia quando o sinal volta.

- Publicado pelo GitHub Pages (branch `main`, raiz).
- Os dados ficam no Supabase; `config.js` contém só a chave **pública** (publicável). O acesso é controlado pelas regras do banco.
- Ao publicar uma versão nova, aumente `VERSAO` em `sw.js`.
