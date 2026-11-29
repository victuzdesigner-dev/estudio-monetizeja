import { createHmac, timingSafeEqual } from "node:crypto";
import { planoPorCodigo } from "../planos.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digits = /^\d{1,30}$/;
const mp = "https://api.mercadopago.com";
const day = 86400000;

function json(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

function configuredOrigin(input) {
  try {
    const u = new URL(input);
    return u.protocol === "https:" && u.href === u.origin + "/" && !u.username && !u.password ? u.origin : "";
  } catch { return ""; }
}

function legacyServiceRole(key) {
  try {
    const parts = key.split(".");
    return parts.length === 3 && JSON.parse(Buffer.from(parts[1],"base64url").toString()).role === "service_role";
  } catch { return false; }
}

function settings(env) {
  const SUPABASE_URL = configuredOrigin(env.SUPABASE_URL);
  const publishable = env.SUPABASE_PUBLISHABLE_KEY || "";
  const service = env.SUPABASE_SERVICE_ROLE_KEY || "";
  const authReady = SUPABASE_URL.endsWith(".supabase.co") && /^sb_publishable_[\w-]+$/.test(publishable)
    && (/^sb_secret_[\w-]+$/.test(service) || legacyServiceRole(service));
  const origin = configuredOrigin(env.PORTAL_ORIGIN);
  const mode = env.CHECKOUT_MODE === "sandbox" ? "sandbox" : "production";
  const payment = mode => {
    const live = mode === "production";
    const token = live ? env.MP_PROD_ACCESS_TOKEN : env.MP_ACCESS_TOKEN;
    const collector = live ? env.MP_PROD_COLLECTOR_ID : env.MP_COLLECTOR_ID;
    const secret = live ? env.MP_PROD_WEBHOOK_SECRET : env.MP_WEBHOOK_SECRET;
    const validToken = (live ? /^APP_USR-/ : /^(TEST|APP_USR)-/).test(token || "");
    const validCollector = live && !collector || digits.test(collector || "");
    return { mode, live, token, collector, secret, ready: Boolean(authReady && origin && validToken && validCollector && secret) };
  };
  const checkout = env.CHECKOUT_MODE === mode && payment(mode).ready;
  return { authReady, origin, SUPABASE_URL, publishable, service, checkout, mode, payment };
}

async function getJSON(fetcher, url, init = {}) {
  const r = await fetcher(url, { ...init, signal: AbortSignal.timeout(9000) });
  if (!r.ok) {
    console.warn("Falha ao consultar serviço do portal", {
      servico: url.startsWith(mp + "/") ? "Mercado Pago" : "Supabase",
      recurso: new URL(url).pathname.replace(/\/\d+$/, "/:id"),
      status: r.status,
    });
    throw new Error("Serviço indisponível");
  }
  const body = await r.text();
  return body ? JSON.parse(body) : null;
}
function table(s, fetcher, path, opts = {}) {
  return getJSON(fetcher, s.SUPABASE_URL + "/rest/v1/" + path, {
    ...opts,
    headers: { apikey: s.service, "Content-Type": "application/json",
      ...(legacyServiceRole(s.service) ? {Authorization:"Bearer " + s.service} : {}), ...opts.headers },
  });
}
function qs(query) { return new URLSearchParams(query).toString(); }
function asJSON(body, method = "POST", headers = {}) {
  return { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } };
}

async function verifiedUser(req, s, fetcher) {
  const token = req.headers.get("authorization") || "";
  if (!/^Bearer [\w.\-]{20,5000}$/.test(token)) return null;
  const r = await fetcher(s.SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: s.publishable, Authorization: token }, signal: AbortSignal.timeout(7000),
  });
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new Error("Falha ao verificar conta");
  const user = await r.json();
  if (!uuid.test(user.id || "") || !user.email_confirmed_at || typeof user.email !== "string") return null;
  return { id: user.id, email: user.email.trim().toLowerCase() };
}

async function access(user, s, fetcher) {
  const [invites, orders] = await Promise.all([
    table(s, fetcher, "studio_invites?" + qs({ select:"expires_at", email:"eq." + user.email, limit:1 })),
    table(s, fetcher, "studio_orders?" + qs({ select:"plan_code,access_days,studio_payments!inner(approved_at,status)", user_id:"eq." + user.id,
      "studio_payments.status":"eq.approved", mode:"eq." + s.mode })),
  ]);
  const now = Date.now();
  const convite = invites.find(x => x.expires_at === null || Date.parse(x.expires_at) > now);
  const tipo = s.mode === "sandbox" ? "teste" : "pagamento";
  if (orders.some(o => o.plan_code === "vitalicio" && o.studio_payments.some(p => Number.isFinite(Date.parse(p.approved_at))))) {
    return { tipo, plano:"vitalicio", ate:null };
  }
  if (convite?.expires_at === null) return { tipo:"convite", ate:null };
  const ends = orders.filter(o => o.plan_code === "mensal")
    .flatMap(o => o.studio_payments.map(p => Date.parse(p.approved_at) + o.access_days * day))
    .filter(end => end > now);
  const end = Math.max(...ends);
  if (convite && Date.parse(convite.expires_at) >= end) return { tipo:"convite", ate:convite.expires_at };
  return Number.isFinite(end) ? { tipo, plano:"mensal", ate:new Date(end).toISOString() } : null;
}

function checkoutUrl(text, live) {
  try {
    const u = new URL(text);
    const allowed = live ? /^www\.mercadopago\.com\.br$/ : /^sandbox\.mercadopago\.com(?:\.br)?$/;
    return u.protocol === "https:" && allowed.test(u.hostname)
      && !u.username && !u.password && !u.port ? u.href : "";
  } catch { return ""; }
}

async function createCheckout(req, s, fetcher, user) {
  if (!s.checkout) return json({ erro: "Checkout desativado." }, 503);
  const { mode, live, token } = s.payment(s.mode);
  if (req.headers.get("origin") !== s.origin) return json({ erro: "Origem inválida." }, 403);
  const body = await req.json().catch(() => null);
  const id = body?.pedido;
  const code = body?.plano;
  const plano = planoPorCodigo(code);
  if (typeof id !== "string" || !uuid.test(id)) return json({ erro: "Pedido inválido." }, 400);
  if (!plano) return json({ erro:"Escolha um plano válido." },400);
  const ativo = await access(user, s, fetcher);
  if (ativo && (ativo.ate === null || code === "mensal")) return json({ erro:"Esta conta já tem acesso ativo." },409);
  await table(s, fetcher, "studio_orders?on_conflict=id", asJSON(
    { id, user_id:user.id, amount_cents:plano.centavos, plan_code:code, access_days:plano.dias, mode },
    "POST", { Prefer: "resolution=ignore-duplicates,return=minimal" },
  ));
  const criterio = qs({ id:"eq."+id, user_id:"eq."+user.id, mode:"eq."+mode, plan_code:"eq."+code,
    amount_cents:"eq."+plano.centavos, select:"id,checkout_url,amount_cents,created_at" });
  const [order] = await table(s, fetcher, "studio_orders?" + criterio);
  if (!order) return json({ erro: "Pedido indisponível." }, 409);
  if (Date.now() - Date.parse(order.created_at) > day) return json({ erro:"Pedido expirado. Atualize a página para tentar novamente." }, 409);
  if (checkoutUrl(order.checkout_url, live)) return json({ url: order.checkout_url });
  const retorno = s.origin + "/?retorno=pagamento";
  const pref = await getJSON(fetcher, mp + "/checkout/preferences", asJSON({
    items: [{ id:code, title:"Estudio MonetizeJá — " + plano.nome + (live ? "" : " (teste)"), quantity:1, currency_id:"BRL", unit_price:order.amount_cents/100 }],
    payment_methods:{ installments:1 },
    external_reference:id, payer:{email:user.email}, notification_url:s.origin+"/api/mp-webhook"+(live ? "-producao" : "")+"?source_news=webhooks",
    back_urls:{success:retorno,pending:retorno,failure:retorno},
    expires:true, expiration_date_from:new Date().toISOString(), expiration_date_to:new Date(Date.parse(order.created_at)+day).toISOString(),
  }, "POST", { Authorization: "Bearer " + token, "X-Idempotency-Key": id }));
  const url = checkoutUrl(live ? pref.init_point : pref.sandbox_init_point, live);
  if (!url) return json({erro:"O Mercado Pago não retornou um link de checkout válido."},502);
  const [salvo] = await table(s, fetcher, "studio_orders?" + criterio + "&checkout_url=is.null",
    asJSON({checkout_url:url},"PATCH",{Prefer:"return=representation"}));
  const [mesmo] = salvo ? [salvo] : await table(s,fetcher,"studio_orders?"+criterio);
  return checkoutUrl(mesmo?.checkout_url, live) ? json({url:mesmo.checkout_url}) : json({erro:"Pedido indisponível."},409);
}

export function verificarAssinatura(req, id, secret) {
  const assinatura = new Map((req.headers.get("x-signature") || "").split(",").map(x => x.trim().split("=", 2)));
  const ts = assinatura.get("ts") || "";
  const v1 = assinatura.get("v1") || "";
  const rid = req.headers.get("x-request-id") || "";
  if (!digits.test(id) || !/^\d{10,14}$/.test(ts) || !/^[\da-f]{64}$/i.test(v1) || !/^[\w.-]{1,150}$/.test(rid)) return false;
  const manifest = "id:" + id + ";request-id:" + rid + ";ts:" + ts + ";";
  return timingSafeEqual(createHmac("sha256", secret).update(manifest).digest(), Buffer.from(v1, "hex"));
}

export function conciliarPagamento(payment, order, collector, id, live = false) {
  if (payment.live_mode !== live || String(payment.collector_id) !== String(collector) ||
      String(payment.id) !== id || payment.external_reference !== order.id || payment.currency_id !== "BRL" ||
      Math.round(Number(payment.transaction_amount) * 100) !== order.amount_cents ||
      !Number.isFinite(Date.parse(payment.date_last_updated))) return null;
  const approval = Date.parse(payment.date_approved);
  const approved = payment.status === "approved" && Number(payment.transaction_amount_refunded ?? 0) === 0 && Number.isFinite(approval);
  return {
    p_provider_id:id, p_order_id:order.id, p_status:approved ? "approved" : "inactive",
    p_approved_at:approved ? new Date(approval).toISOString() : null,
    p_updated_at:new Date(payment.date_last_updated).toISOString(),
  };
}

async function webhook(req, s, fetcher, mode) {
  const { ready, live, token, collector: configuredCollector, secret } = s.payment(mode);
  if (!ready) return json({ erro:"Notificações ainda não configuradas." },503);
  const url = new URL(req.url);
  const id = url.searchParams.get("data.id") || "";
  if (!verificarAssinatura(req,id,secret)) {
    console.warn("Webhook de teste rejeitado na verificação", {
      assinaturaPresente: Boolean(req.headers.get("x-signature")),
      identificadorDaRequisicaoPresente: Boolean(req.headers.get("x-request-id")),
      identificadorNaUrl: digits.test(id),
    });
    return json({ erro:"Assinatura inválida." },401);
  }
  const event = await req.json().catch(() => null);
  if (event?.type !== "payment" || String(event?.data?.id) !== id) return new Response(null,{status:200});
  const payment = await getJSON(fetcher, mp + "/v1/payments/" + id, {headers:{Authorization:"Bearer " + token}});
  if (!uuid.test(payment.external_reference || "")) {
    console.warn("Pagamento sem referência de pedido reconhecida");
    return new Response(null,{status:200});
  }
  const [order] = await table(s,fetcher,"studio_orders?"+qs({id:"eq."+payment.external_reference,mode:"eq."+mode,select:"id,amount_cents"}));
  let collector = configuredCollector;
  if (order && live && !collector) {
    const seller = await getJSON(fetcher, mp + "/users/me", {headers:{Authorization:"Bearer " + token}});
    collector = String(seller?.id ?? "");
    if (!digits.test(collector)) return json({ erro:"Conta vendedora indisponível." },503);
  }
  const record = order && conciliarPagamento(payment,order,collector,id,live);
  if (record) await table(s,fetcher,"rpc/studio_record_payment",asJSON(record));
  else console.warn("Pagamento não conciliado", {
    pedidoEncontrado: Boolean(order),
    sandbox: payment.live_mode === false,
    vendedorConfere: String(payment.collector_id) === collector,
    identificadorConfere: String(payment.id) === id,
    moedaConfere: payment.currency_id === "BRL",
    valorConfere: Boolean(order && Math.round(Number(payment.transaction_amount) * 100) === order.amount_cents),
    dataValida: Number.isFinite(Date.parse(payment.date_last_updated)),
  });
  return new Response(null,{status:200});
}

async function criarRoteiro(req, s, fetcher, user) {
  if (!await access(user, s, fetcher)) return json({erro:"Sua conta precisa de acesso ao Estúdio."},403);
  const chave = req.headers.get("x-gemini-key") || "";
  const raw = await req.text();
  if (raw.length > 16000) return json({erro:"A ideia ultrapassa o limite de tamanho."},413);
  let entrada;
  try { entrada = JSON.parse(raw); } catch { return json({erro:"Envie uma ideia e a quantidade de cenas."},400); }
  const ideia = typeof entrada?.ideia === "string" ? entrada.ideia.trim() : "";
  const cenas = entrada?.cenas;
  if (!ideia || ideia.length > 2500 || !Number.isInteger(cenas) || cenas < 1 || cenas > 10 || !/^[\w-]{20,200}$/.test(chave)) {
    return json({erro:"Confira a ideia, o número de cenas e a chave da API Gemini."},400);
  }
  const resposta = await fetcher("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent", {
    ...asJSON({
      systemInstruction:{parts:[{text:"Escreva uma novelinha em português brasileiro. Entregue título, sinopse, ficha visual dos personagens, cenas numeradas e uma legenda curta para postagem. Cada cena deve ter falas e um prompt independente para o Google Flow com ambiente, aparência consistente dos personagens, enquadramento, movimento e ação. Escreva em texto simples."}]},
      contents:[{parts:[{text:`Quantidade de cenas: ${cenas}\nIdeia: ${ideia}`}]}],
      generationConfig:{maxOutputTokens:3600, thinkingConfig:{thinkingBudget:0}},
    }, "POST", {"x-goog-api-key":chave}),
    signal:AbortSignal.timeout(22000),
  });
  if (resposta.status === 429) return json({erro:"O Gemini atingiu a cota desta chave. Confira o limite no Google AI Studio."},429);
  if ([400,401,403].includes(resposta.status)) return json({erro:"O Gemini recusou a solicitação. Confira a chave e as permissões no Google AI Studio."},422);
  if (!resposta.ok) return json({erro:"O Gemini está indisponível. Tente novamente em instantes."},502);
  const dados = await resposta.json();
  const roteiro = (dados.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("\n").trim();
  return roteiro ? json({roteiro}) : json({erro:"O Gemini não devolveu um roteiro. Tente reformular a ideia."},422);
}

export function createPortal(env = process.env, fetcher = fetch) {
  return async function handle(req) {
    const route = new URL(req.url).pathname;
    const s = settings(env);
    const methods = {"/api/config":"GET","/api/conta":"GET","/api/checkout":"POST","/api/mp-webhook":"POST","/api/mp-webhook-producao":"POST","/api/roteiro":"POST"};
    if (!Object.hasOwn(methods,route)) return json({erro:"Página não encontrada."},404);
    if (req.method !== methods[route]) return json({erro:"Método não permitido."},405);
    if (route === "/api/config") return json({
      disponivel:s.authReady,
      ...(s.authReady ? {supabaseUrl:s.SUPABASE_URL,publishableKey:s.publishable} : {}),
      checkout:s.checkout,
    });
    if (!s.authReady) return json({erro:"O portal piloto ainda não foi configurado."},503);
    try {
      if (route === "/api/mp-webhook") return await webhook(req,s,fetcher,"sandbox");
      if (route === "/api/mp-webhook-producao") return await webhook(req,s,fetcher,"production");
      const user = await verifiedUser(req,s,fetcher);
      if (!user) return json({erro:"Entre com uma conta de e-mail confirmado."},401);
      if (route === "/api/checkout") return await createCheckout(req,s,fetcher,user);
      if (route === "/api/roteiro") return await criarRoteiro(req,s,fetcher,user);
      return json({ email:user.email, acesso:await access(user,s,fetcher), checkout:s.checkout, checkoutMode:s.mode });
    } catch {
      return json({erro:"Serviço indisponível no momento. Tente novamente."},502);
    }
  };
}

export default createPortal();
