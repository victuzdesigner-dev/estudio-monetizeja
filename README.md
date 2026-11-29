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

## Testar checkout

Crie uma aplicação Checkout Pro (via Preferences API) em Suas integrações no Mercado Pago. Use uma conta de teste como vendedor e outra como comprador.

1. Em configuração de Webhooks do Mercado Pago, selecione o ambiente de teste, cadastre `https://SEU-SITE.netlify.app/api/mp-webhook` e selecione o evento Pagamentos. Use um domínio estável que o Mercado Pago consiga alcançar sem login na Netlify.
2. Em Project configuration → Environment variables no projeto da Netlify, adicione `MP_ACCESS_TOKEN` com o token do vendedor de teste, `MP_COLLECTOR_ID` com o User ID do vendedor que corresponde ao token e `MP_WEBHOOK_SECRET` com a assinatura secreta do webhook. Marque o token e a assinatura como segredos. Salve as credenciais diretamente no painel da Netlify no ambiente do deploy de teste.
3. Confirme `PORTAL_ORIGIN` com o endereço HTTPS da Netlify sem a barra ao final, defina `CHECKOUT_MODE=sandbox` no ambiente de teste e faça um novo deploy. O arquivo `.env.example` lista os nomes das variáveis sem os valores.

Com `CHECKOUT_MODE=sandbox`, o portal abre apenas o checkout de teste e só ativa o acesso após confirmar o pagamento com o Mercado Pago. O mensal custa R$ 10 e libera 30 dias, com renovação manual. O vitalício custa R$ 24,90 em pagamento único e libera acesso sem vencimento. Confira no checkout se o Pix está disponível para a conta de teste. O piloto aceita apenas transações simuladas.

Valide com uma segunda conta se um usuário novo aparece sem acesso, recebe a liberação após convite ou aprovação, e perde a liberação de teste após revogação ou estorno. Confira também se o redirecionamento de volta ao portal, sozinho, jamais ativa o acesso.

Para o lançamento, será preciso implementar e validar o modo de produção com as credenciais de produção e vincular as permissões do portal ao estúdio. Este pacote permite o teste de integração. O modo `sandbox` recusa pagamentos reais.

## Produção de vídeo

O portal controla acesso ao piloto. Os cortes e as gerações continuam na instalação Windows. Essa instalação usa Flask, FFmpeg, arquivos locais e um perfil dedicado do Chrome para as sessões do Gemini e do Flow. O botão de login do Google do portal autentica a conta no Supabase.

Antes de vender a ferramenta, valide a instalação em um segundo Windows com o perfil e a conta Google de outro usuário. Teste uma geração completa até o download e um fluxo de cortes. Para oferecer produção inteiramente online, será preciso hospedar os trabalhos de vídeo com armazenamento e credenciais isolados por conta, definir os limites de uso e validar os serviços Google que farão a geração.

## Desenvolvimento

### Piloto de clipes por link e imagens da OpenAI

Os recortes por link usam um serviço separado com FFmpeg e yt-dlp. O Blueprint `render.yaml` cria o serviço de teste Docker a partir da branch `piloto-clipes-links`. Use uma única instância e defina `CLIP_WORKER_TOKEN` como um segredo aleatório de pelo menos 32 caracteres ASCII alfanuméricos, hífens ou sublinhados. Configure o mesmo segredo na Netlify e a URL HTTPS do serviço em `CLIP_WORKER_URL`. O portal autentica o cliente, verifica o acesso e passa apenas o identificador da conta ao serviço. Os arquivos ficam temporariamente no serviço e são copiados para a biblioteca do navegador.

Teste links públicos de um canal YouTube e de um perfil TikTok, além de um vídeo individual. Instagram e Facebook entram por link individual de vídeo, conforme a plataforma disponibilizar os arquivos. O piloto aceita até cinco originais de até três minutos por lote e até 18 clipes. Os pedidos e arquivos temporários ficam na única instância e expiram em uma hora após o fim. Reiniciar a instância encerra os pedidos ativos. Valide o processamento no serviço hospedado antes de publicar a branch no portal principal.

Para ativar imagens OpenAI, aplique `supabase/006_cota_openai.sql` e guarde `STUDIO_OPENAI_API_KEY` como segredo de Functions na Netlify. A função limita o piloto a dez solicitações de imagem por dia no total e cinco por conta no horário de Brasília. O Gemini continua responsável pelo roteiro. A OpenAI é chamada apenas pelo servidor do Estúdio.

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
