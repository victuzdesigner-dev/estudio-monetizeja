# Estudio MonetizeJá

O Estúdio abre no navegador depois de verificar o e-mail da conta no Supabase. Os planos públicos direcionam ao WhatsApp para atendimento e liberação manual. Os clipes e o status de publicação ficam no armazenamento do navegador, separados pelo e-mail da conta.

## Configurar o portal

1. Extraia este projeto para um repositório Git e importe-o na Netlify Free. O arquivo `netlify.toml` define o build, a pasta `dist` e as funções.
2. No Supabase, crie um projeto e aplique `supabase/001_portal.sql` seguido de `supabase/002_planos.sql` pelo SQL Editor. Se você já instalou o piloto anterior, aplique apenas `002_planos.sql`. Em Authentication, configure o endereço público do portal como Site URL e inclua esse mesmo endereço na lista de redirecionamentos permitidos. Para enviar links a usuários externos, configure o SMTP do projeto.
3. Para login com Google, crie um cliente OAuth para aplicação web no Google Cloud. Cadastre como URI de redirecionamento o callback exibido na configuração do provedor Google do Supabase. Adicione o ID e o segredo do cliente nessa configuração.
4. Na Netlify, abra Project configuration → Environment variables no projeto e configure as variáveis de `.env.example`. Use a chave publicável do Supabase em `SUPABASE_PUBLISHABLE_KEY` e a chave secreta do servidor em `SUPABASE_SERVICE_ROLE_KEY`. Marque a chave privada como segredos e use o domínio final sem barra ao final em `PORTAL_ORIGIN`.
5. Use `CHECKOUT_MODE=off` em uma nova instalação com venda manual. Faça um novo deploy após configurar as variáveis.

## Liberar um e-mail

No Supabase, abra Table Editor e selecione `studio_invites`. Clique em Insert row e informe o e-mail em letras minúsculas. Preencha `expires_at` com data e horário de vencimento do plano mensal ou deixe `null` para o vitalício. Para renovar, edite a linha existente. O cliente entra no Estúdio com a conta Google desse mesmo e-mail.

O SQL Editor também permite inserir ou atualizar o acesso com data de vencimento calculada automaticamente.

```sql
insert into public.studio_invites (email, expires_at)
values ('cliente@example.com', now() + interval '30 days')
on conflict (email) do update set expires_at = excluded.expires_at;
```

A pessoa precisa confirmar esse mesmo e-mail ou entrar pelo Google com a conta correspondente. Para revogar um convite, exclua a linha desse e-mail em `studio_invites`. Um acesso concedido por pagamento segue a validade do próprio pedido.

## Piloto de clipes no plano gratuito

Os cortes por link usam um contêiner com FFmpeg e yt-dlp. O Blueprint `render.yaml` usa o plano Free do Render e a branch `piloto-clipes-links`. Use um workspace sem forma de pagamento para que a hospedagem pare ao atingir os limites gratuitos. Use uma instância e configure `CLIP_WORKER_TOKEN` como um segredo aleatório de pelo menos 32 caracteres ASCII alfanuméricos, hífens ou sublinhados. Na Netlify, adicione o mesmo segredo como variável de Functions e a origem HTTPS do serviço em `CLIP_WORKER_URL`.

Teste um canal público do YouTube, um perfil do TikTok e um link individual no serviço hospedado antes de publicar no portal principal. O piloto aceita até cinco originais de até três minutos por lote e até 18 clipes. Instagram e Facebook entram por link individual quando disponibilizam a mídia. Os resultados ficam temporariamente no serviço e são salvos na biblioteca do navegador. O serviço gratuito pode dormir ou reiniciar e perder os pedidos ativos.

O portal do piloto usa autenticação do Supabase, processamento de clipes e o guia de publicação com imagens estáticas. Os planos continuam por atendimento no WhatsApp e a liberação por e-mail continua manual.

## Desenvolvimento

A aba **Trends e vídeos da semana** usa uma seleção editorial. Edite `src/trends.json` para incluir ou trocar as referências. Cada entrada tem plataforma, categoria, título, dica e URL pública. Faça um novo deploy para publicar a seleção.

```sh
npm ci
npm test
npm run build
npm run preview:local
```

Acesse `http://127.0.0.1:5056` e entre com a conta de demonstração para abrir a área de Clipes. A demonstração usa armazenamento da aba e não chama o Supabase nem o Mercado Pago.

- [Funções da Netlify](https://docs.netlify.com/build/functions/api/)
- [Login com Google no Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
- [SMTP no Supabase](https://supabase.com/docs/guides/auth/auth-smtp)
- [Contas de teste no Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/test-accounts)
- [Notificações de pagamento no Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications)
- [Variáveis de ambiente na Netlify](https://docs.netlify.com/build/environment-variables/overview/)
