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

async function criarRoteiro(req, s, fetcher, user, segredo, imagem = false, openai = "") {
  if (!await access(user, s, fetcher)) return json({erro:"Sua conta precisa de acesso ao Estúdio."},403);
  const chave = (imagem && openai ? openai : segredo || "").trim();
  if (!chave) return json({erro:"A criação de cenas ainda está sendo configurada no Estúdio."},503);
  if (!/^[\x21-\x7e]{20,1024}$/.test(chave)) return json({erro:"A credencial de criação do Estúdio está inválida."},503);
  const raw = await req.text();
  if (raw.length > 16000) return json({erro:"A ideia ultrapassa o limite de tamanho."},413);
  let entrada;
  try { entrada = JSON.parse(raw); } catch { return json({erro:"Envie uma ideia e a quantidade de cenas."},400); }
  const ideia = typeof entrada?.ideia === "string" ? entrada.ideia.trim() : "";
  const cenas = entrada?.cenas;
  if (!ideia || ideia.length > 2500 || (!imagem && (!Number.isInteger(cenas) || cenas < 1 || cenas > 5))) {
    return json({erro:"Confira a ideia e a quantidade de cenas."},400);
  }
  const cota = imagem && openai
    ? await table(s,fetcher,"rpc/studio_reserve_openai_image",asJSON({p_account:user.id}))
    : await table(s,fetcher,"rpc/studio_reserve_creation",asJSON({p_account:user.id,p_kind:imagem ? "image" : "script"}));
  if (cota === "account") return json({erro:"Você atingiu o limite diário de criação. A cota renova à meia-noite, horário de Brasília."},429);
  if (cota === "global") return json({erro:"O Estúdio atingiu o limite diário de criação. A cota renova à meia-noite, horário de Brasília."},429);
  if (cota !== "ok") return json({erro:"Não foi possível reservar uma geração. Tente mais tarde."},503);
  if (imagem) {
    if (openai) {
      const resposta = await fetcher("https://api.openai.com/v1/images/generations",{
        ...asJSON({model:"gpt-image-2.6-flare",prompt:`Frame inicial de uma cena de novelinha vertical, sem texto sobreposto. ${ideia}`,
          n:1,size:"720x1280",quality:"low",output_format:"webp"},"POST",{Authorization:`Bearer ${chave}`}),
        signal:AbortSignal.timeout(52000),redirect:"error",
      });
      if (!resposta.ok) {
        console.warn("OpenAI recusou imagem",{status:resposta.status});
        return json({erro:resposta.status === 429 ? "A OpenAI limitou as imagens. Confira a cota e o saldo do projeto de API do Estúdio." :
          "A OpenAI não conseguiu gerar a imagem. Confira as permissões do projeto de API do Estúdio."},resposta.status === 429 ? 429 : 422);
      }
      const dados = await resposta.json();
      const imagem64 = dados.data?.[0]?.b64_json;
      if (typeof imagem64 !== "string" || !imagem64 || imagem64.length > 6_000_000) return json({erro:"O serviço de imagem não devolveu um arquivo utilizável."},502);
      return new Response(Buffer.from(imagem64,"base64"),{headers:{"Content-Type":"image/webp","Cache-Control":"no-store"}});
    }
    const resposta = await fetcher("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent", {
      ...asJSON({contents:[{parts:[{text:ideia}]}],generationConfig:{responseModalities:["IMAGE"],imageConfig:{aspectRatio:"9:16"}}},"POST",{"x-goog-api-key":chave}),
      signal:AbortSignal.timeout(40000),
    });
    if (!resposta.ok) {
      console.warn("Gemini recusou a geração", {etapa:"imagem", modelo:"gemini-3.1-flash-lite-image", status:resposta.status});
      return falhaCriacao(resposta.status, "imagem");
    }
    const dados = await resposta.json();
    const img = dados.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData;
    if (!img || !/^image\/(jpeg|png|webp)$/.test(img.mimeType)) return json({erro:"O Gemini não devolveu uma imagem para esta cena."},422);
    return new Response(Buffer.from(img.data,"base64"),{headers:{"Content-Type":img.mimeType,"Cache-Control":"no-store"}});
  }
  const pedido = {
    ...asJSON({
      systemInstruction:{parts:[{text:"Escreva uma novelinha em português brasileiro. Cada cena tem falas, um prompt detalhado para uma imagem vertical e um prompt independente para animar a cena no Google Flow. Repita a aparência visual dos personagens em cada prompt de imagem. Respeite a quantidade solicitada."}]},
      contents:[{parts:[{text:`Quantidade de cenas: ${cenas}\nIdeia: ${ideia}`}]}],
      generationConfig:{maxOutputTokens:4800, responseMimeType:"application/json", responseSchema:{
        type:"OBJECT", required:["titulo","sinopse","legenda","cenas"], properties:{
          titulo:{type:"STRING"}, sinopse:{type:"STRING"}, legenda:{type:"STRING"},
          cenas:{type:"ARRAY", minItems:cenas, maxItems:cenas, items:{type:"OBJECT", required:["titulo","falas","imagem","video"], properties:{
            titulo:{type:"STRING"}, falas:{type:"STRING"}, imagem:{type:"STRING"}, video:{type:"STRING"},
          }}},
        },
      }},
    }, "POST", {"x-goog-api-key":chave}),
    signal:AbortSignal.timeout(40000),
  };
  let modelo = "gemini-3.5-flash-lite";
  const gerar = id => fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${id}:generateContent`, pedido);
  let resposta = await gerar(modelo);
  if (resposta.status === 404 || resposta.status === 503) {
    console.warn("Gemini recusou a geração", {etapa:"roteiro", modelo, status:resposta.status});
    await resposta.body?.cancel();
    modelo = "gemini-3.1-flash-lite";
    resposta = await gerar(modelo);
  }
  if (!resposta.ok) {
    console.warn("Gemini recusou a geração", {etapa:"roteiro", modelo, status:resposta.status});
    return falhaCriacao(resposta.status, "roteiro");
  }
  const dados = await resposta.json();
  const roteiro = (dados.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("\n").trim();
  let projeto;
  try { projeto = JSON.parse(roteiro); } catch { return json({erro:"O Gemini não devolveu um roteiro completo. Tente novamente."},422); }
  if (projeto?.cenas?.length !== cenas || !Array.isArray(projeto.cenas) || !projeto.cenas.every(c => c?.imagem && c?.video)) {
    return json({erro:"O Gemini não devolveu todas as cenas. Tente novamente."},422);
  }
  return json({projeto});
}

function falhaCriacao(status, etapa) {
  if (status === 429 && etapa === "imagem") return json({erro:"O Google limitou a geração de imagens. O roteiro e os prompts já estão disponíveis. Confira a cota e o faturamento do projeto no Google AI Studio."},429);
  if (status === 429) return json({erro:`O Gemini atingiu a cota de ${etapa} do Estúdio.`},429);
  if (status === 402) return json({erro:`O Google exige faturamento ativo para gerar ${etapa}.`},422);
  if (status === 401 || status === 403) return json({erro:`O Google recusou o acesso do Estúdio à geração de ${etapa}. Confira a chave e as permissões do projeto.`},422);
  if (status === 404) return json({erro:`O modelo de ${etapa} não está disponível no projeto Gemini do Estúdio.`},422);
  if (status === 400) return json({erro:`O Gemini rejeitou os parâmetros de ${etapa}.`},422);
  return json({erro:`O Gemini falhou ao gerar ${etapa} (HTTP ${status}).`},502);
}

async function descobrir(req, env, fetcher) {
  const busca = new URL(req.url).searchParams;
  const chave = env.YOUTUBE_API_KEY || req.headers.get("x-youtube-key") || "";
  const termo = (busca.get("q") || "").trim().slice(0,100);
  const perfil = (busca.get("perfil") || "").trim().replace(/^https:\/\/(?:www\.)?youtube\.com\//i, "").replace(/\/$/, "");
  if (!/^[\w-]{20,200}$/.test(chave)) return json({erro:"Informe uma chave com a YouTube Data API ativada."},400);
  if (!termo && !perfil) return json({erro:"Informe um nicho ou o @perfil do YouTube."},400);
  const consulta = async (recurso, params) => {
    const resposta = await fetcher(`https://www.googleapis.com/youtube/v3/${recurso}?${qs(params)}`, {headers:{"x-goog-api-key":chave}, signal:AbortSignal.timeout(9000)});
    return resposta.ok ? resposta.json() : null;
  };
  let channelId;
  if (perfil) {
    if (!/^@[\p{L}\p{N}_.-]{2,40}$/u.test(perfil)) return json({erro:"Informe um @perfil ou o endereço youtube.com/@perfil."},400);
    const canal = await consulta("channels",{part:"id",forHandle:perfil});
    if (!canal) return json({erro:"Confira a chave, a ativação da YouTube Data API e a cota."},422);
    channelId = canal.items?.[0]?.id;
    if (!channelId) return json({erro:"Perfil não encontrado no YouTube."},404);
  }
  const itens = await consulta("search",{
    part:"snippet",type:"video",maxResults:"12",regionCode:"BR",relevanceLanguage:"pt",
    ...(channelId ? {channelId,order:"date"} : {q:termo,order:"viewCount",publishedAfter:new Date(Date.now()-14*day).toISOString()}),
  });
  if (!itens) return json({erro:"A busca falhou. Confira a chave e a cota da YouTube Data API."},422);
  return json({videos:(itens.items || []).filter(v => /^[\w-]{11}$/.test(v.id?.videoId) && v.snippet).map(v => ({
    id:v.id.videoId, titulo:v.snippet.title, canal:v.snippet.channelTitle, data:v.snippet.publishedAt,
  }))});
}

const apiGemini = "https://generativelanguage.googleapis.com/v1beta/";

async function videoPorPrompt(req, s, fetcher, user, rota) {
  if (!await access(user,s,fetcher)) return json({erro:"Sua conta precisa de acesso ao Estúdio."},403);
  const chave = req.headers.get("x-gemini-key") || "";
  if (!/^[\w-]{20,200}$/.test(chave)) return json({erro:"Informe uma chave Gemini com faturamento ativo."},400);
  const headers = {"x-goog-api-key":chave};
  const opcoes = {headers, redirect:"error", signal:AbortSignal.timeout(45000)};
  const params = new URL(req.url).searchParams;
  const id = params.get("id") || "";
  let resposta;
  if (rota === "/api/video-gerar") {
    const entrada = await req.json().catch(() => null);
    const prompt = typeof entrada?.prompt === "string" ? entrada.prompt.trim() : "";
    if (entrada?.aceitouCusto !== true || !prompt || prompt.length > 2500) return json({erro:"Confira o prompt e confirme o custo da geração."},400);
    resposta = await fetcher(apiGemini + "interactions", {...opcoes,...asJSON({
      model:"gemini-omni-1.2-flash", input:prompt, background:true, store:true,
      response_format:{type:"video",aspect_ratio:"9:16",resolution:"360p",duration:"8s",delivery:"uri"},
    },"POST",headers)});
  } else {
    if (!/^[\w-]{3,220}$/.test(id)) return json({erro:"Identificador de cena inválido."},400);
    if (rota === "/api/video-estado") resposta = await fetcher(apiGemini + "interactions/" + id, opcoes);
    else {
      const estado = await fetcher(apiGemini + "files/" + id,opcoes);
      if (estado.status === 404) return json({pendente:true},202);
      if (!estado.ok) return json({erro:"Não consegui consultar o arquivo desta cena no Gemini."},422);
      const {state} = await estado.json();
      if (state === "PROCESSING") return json({pendente:true},202);
      if (state !== "ACTIVE") return json({erro:"O Gemini não conseguiu disponibilizar o clipe desta cena."},422);
      const download = await fetcher(`${apiGemini}files/${id}:download?alt=media`, {...opcoes,redirect:"manual"});
      let arquivo = download;
      if ([301,302,303,307,308].includes(download.status)) {
        const destino = new URL(download.headers.get("location") || "/",apiGemini);
        if (destino.protocol !== "https:" || destino.username || destino.password || destino.port ||
            !(destino.hostname === "storage.googleapis.com" || destino.hostname.endsWith(".googleusercontent.com"))) {
          return json({erro:"O endereço de download devolvido pelo Gemini não é compatível."},502);
        }
        arquivo = await fetcher(destino.href,{signal:opcoes.signal,redirect:"error"});
      }
      if (arquivo.status === 404 || arquivo.status === 409) return json({pendente:true},202);
      if (!arquivo.ok || !/^video\/mp4(?:;|$)/i.test(arquivo.headers.get("content-type") || "") || !arquivo.body) {
        return json({erro:"O Gemini ainda não liberou um MP4 utilizável para esta cena."},422);
      }
      const maximo = 18 * 1024 * 1024;
      if (Number(arquivo.headers.get("content-length")) > maximo) return json({erro:"O clipe excede o limite de exportação do portal."},413);
      let bytes = 0;
      const stream = arquivo.body.pipeThrough(new TransformStream({transform(parte,controle) {
        bytes += parte.byteLength;
        if (bytes > maximo) controle.error(new Error("Clipe acima do limite de exportação."));
        else controle.enqueue(parte);
      }}));
      return new Response(stream,{headers:{"Content-Type":"video/mp4","Cache-Control":"no-store"}});
    }
  }
  if (resposta.status === 429) return json({erro:"A cota do Gemini foi atingida. Confira seu projeto no Google AI Studio."},429);
  if (!resposta.ok) return json({erro:"O Gemini recusou a geração. Confira a chave, o faturamento e a disponibilidade do modelo."},422);
  const dados = await resposta.json();
  if (!/^[\w-]{3,220}$/.test(dados.id || "")) return json({erro:"O Gemini não devolveu o identificador da geração."},502);
  const midia = dados.output_video || (dados.steps || []).filter(p => p.type === "model_output")
    .flatMap(p => p.content || []).find(p => p.type === "video");
  const arquivo = typeof midia?.uri === "string" && midia.uri.match(/^(?:https:\/\/generativelanguage\.googleapis\.com\/(?:download\/)?v1beta\/)?files\/([\w-]+)(?::download)?(?:\?.*)?$/)?.[1];
  if (dados.status === "completed" && !arquivo) return json({erro:"O Gemini concluiu a cena sem devolver um vídeo para baixar."},422);
  if (["failed","cancelled","incomplete","requires_action"].includes(dados.status)) return json({erro:"A geração desta cena foi interrompida pelo Gemini."},422);
  return json({id:dados.id, ...(arquivo ? {arquivo} : {})});
}

async function clipesPorLink(req, s, fetcher, user, env, route) {
  if (!await access(user,s,fetcher)) return json({erro:"Sua conta precisa de acesso ao Estúdio."},403);
  const origem = configuredOrigin(env.CLIP_WORKER_URL);
  const token = env.CLIP_WORKER_TOKEN || "";
  if (!origem || !/^[\w-]{32,200}$/.test(token)) return json({erro:"O processamento de clipes por link aguarda a conexão do servidor de vídeo."},503);
  const headers = {Authorization:`Bearer ${token}`,"X-Studio-Account":user.id};
  const opcoes = {headers,signal:AbortSignal.timeout(18000),redirect:"error"};
  const query = new URL(req.url).searchParams;
  const id = query.get("id") || "";
  let resposta;
  if (route === "/api/clipes-iniciar") {
    const raw = await req.text();
    if (raw.length > 4000) return json({erro:"O endereço é longo demais."},413);
    let dados;
    try { dados = JSON.parse(raw); } catch { return json({erro:"Informe um link de perfil ou vídeo."},400); }
    if (dados?.direitos !== true) return json({erro:"Confirme que pode usar esses vídeos."},400);
    resposta = await fetcher(origem+"/jobs",{...opcoes,...asJSON(dados,"POST",headers)});
  } else {
    if (!/^[a-f0-9]{32}$/.test(id)) return json({erro:"Lote inválido."},400);
    let destino = `${origem}/jobs/${id}`;
    if (route === "/api/clipes-arquivo") {
      const nome = query.get("nome") || "";
      const inicio = Number(query.get("inicio") || 0);
      if (!/^video-[1-8]-clipe-\d{1,2}\.mp4$/.test(nome) || !Number.isSafeInteger(inicio) || inicio < 0 || inicio >= 80_000_000) return json({erro:"Clipe inválido."},400);
      destino += `/${nome}`;
      headers.Range = `bytes=${inicio}-${inicio+2_999_999}`;
      resposta = await fetcher(destino,opcoes);
      const faixa = resposta.headers.get("content-range");
      const info = faixa?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      if (resposta.status === 206 && info && Number(info[1]) === inicio && Number(info[2])-inicio < 3_000_000 && Number(info[3]) <= 80_000_000) {
        return new Response(resposta.body,{status:206,headers:{"Content-Type":"video/mp4","Cache-Control":"no-store","Content-Range":faixa}});
      }
      if (resposta.status === 404) return json({erro:"Clipe indisponível ou expirado."},404);
      return json({erro:"O servidor de clipes devolveu um arquivo inválido."},502);
    }
    resposta = await fetcher(destino,opcoes);
  }
  if (resposta.status === 404) return json({erro:"Lote não encontrado ou expirado."},404);
  if (resposta.status >= 500 || !resposta.headers.get("content-type")?.includes("application/json")) return json({erro:"O servidor de clipes não respondeu corretamente."},502);
  return json(await resposta.json(),resposta.status);
}

export function createPortal(env = process.env, fetcher = fetch) {
  return async function handle(req) {
    const route = new URL(req.url).pathname;
    const s = settings(env);
    const methods = {"/api/config":"GET","/api/conta":"GET","/api/checkout":"POST","/api/mp-webhook":"POST","/api/mp-webhook-producao":"POST","/api/roteiro":"POST","/api/cena":"POST","/api/descobrir":"GET"};
    const rotasVideo = {"/api/video-gerar":"POST","/api/video-estado":"GET","/api/video-arquivo":"GET"};
    const rotasClipes = {"/api/clipes-iniciar":"POST","/api/clipes-estado":"GET","/api/clipes-arquivo":"GET"};
    Object.assign(methods,rotasVideo,rotasClipes);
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
      if (route === "/api/roteiro") return await criarRoteiro(req,s,fetcher,user,env.STUDIO_GEMINI_API_KEY);
      if (route === "/api/cena") return await criarRoteiro(req,s,fetcher,user,env.STUDIO_GEMINI_API_KEY,true,env.STUDIO_OPENAI_API_KEY);
      if (route === "/api/descobrir") return await descobrir(req,env,fetcher);
      if (Object.hasOwn(rotasVideo,route)) return await videoPorPrompt(req,s,fetcher,user,route);
      if (Object.hasOwn(rotasClipes,route)) return await clipesPorLink(req,s,fetcher,user,env,route);
      return json({ email:user.email, acesso:await access(user,s,fetcher), checkout:s.checkout, checkoutMode:s.mode });
    } catch {
      return json({erro:"Serviço indisponível no momento. Tente novamente."},502);
    }
  };
}

export default createPortal();
