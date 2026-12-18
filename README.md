# Entregas Seu Ninico — app do motorista

App web (PWA) que o motorista instala pelo navegador do celular: rotas do dia, baixa com foto do canhoto,
devoluções e tentativas de entrega. Funciona sem sinal e envia quando o sinal volta.

- Publicado pelo GitHub Pages (branch `main`, raiz).
- Os dados ficam no Supabase; `config.js` contém só a chave **pública** (publicável). O acesso é controlado pelas regras do banco.
- Ao publicar uma versão nova, aumente `VERSAO` em `sw.js`.

## Painel da logística (`/painel/`)

Endereço: https://seuninico.github.io/entregas/painel/ — telas Painel, Rotas, Motoristas e Fechamentos.

- Login por e-mail e senha de **gestor**. Para criar ou trocar a senha de um gestor, rode no SQL Editor do Supabase:
  `select criar_login_gestor('email@empresa.com', 'Nome', 'senha com 8 ou mais caracteres');`
- Só quem está na tabela `gestores` (ativo) vê os dados; as regras do banco (`sou_gestor()`) garantem isso.
- O painel usa o mesmo `config.js` do app (chave pública). Atualiza sozinho a cada minuto.
