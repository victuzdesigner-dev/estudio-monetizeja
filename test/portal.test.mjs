import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {createPortal, conciliarPagamento, verificarAssinatura} from "../server/portal.mjs";

const site = "https://piloto.example.com";
const id = "b6b4320a-de1d-49e5-8d5e-e0d3f383348b";
const userId = "3e359c37-3e68-4035-8aa0-d93eccce88aa";
const provider = "123456789";
const secret = "teste-local-nao-real";
const signedUser = {Authorization:"Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaa", Origin:site};
const env = {
  PORTAL_ORIGIN:site,SUPABASE_URL:"https://fixture.supabase.co",SUPABASE_PUBLISHABLE_KEY:"sb_publishable_fixture",
  SUPABASE_SERVICE_ROLE_KEY:"sb_secret_fixture",CHECKOUT_MODE:"sandbox",
  MP_ACCESS_TOKEN:"APP_USR-fixture",MP_COLLECTOR_ID:"9944",MP_WEBHOOK_SECRET:secret,
};
const order={id,amount_cents:1000,access_days:30,created_at:new Date().toISOString(),checkout_url:null};
const payment={id:provider,external_reference:id,live_mode:false,collector_id:9944,currency_id:"BRL",
  status:"approved",transaction_amount:10,transaction_amount_refunded:0,date_approved:"2026-11-28T11:00:00Z",
  date_last_updated:"2026-11-28T11:01:00Z"};
const mock = value => Response.json(value);
const newUser = confirmed => mock({id:userId,email:"Pessoa@Example.com",email_confirmed_at:confirmed?"2026-11-28":null});
function get(path,headers={}) { return new Request(site+path,{headers}); }
function post(path,body,headers={}) { return new Request(site+path,{method:"POST",headers,body:JSON.stringify(body)}); }

test("config pública não devolve chaves privadas e checkout default permanece desligado", async () => {
  const app = createPortal({...env,CHECKOUT_MODE:"off"});
  const cfg = await (await app(get("/api/config"))).json();
  assert.equal(cfg.disponivel,true);
  assert.equal(cfg.checkout,false);
  assert.equal(cfg.publishableKey,"sb_publishable_fixture");
  assert(!JSON.stringify(cfg).includes("sb_secret_fixture"));
  const trocado = await (await createPortal({...env,SUPABASE_PUBLISHABLE_KEY:"sb_secret_errado"})(get("/api/config"))).json();
  assert.equal(trocado.disponivel,false);
  assert.equal(trocado.publishableKey,undefined);
});
test("visualização de conta exige token verificado e e-mail confirmado", async () => {
  const app=createPortal(env,async()=>newUser(false));
  assert.equal((await app(get("/api/conta"))).status,401);
  assert.equal((await app(get("/api/conta",signedUser))).status,401);
});
test("convite pertence ao endereço confirmado", async () => {
  const app=createPortal(env,async (u,opts)=>{
    if(u.includes("/auth/v1/user")) return newUser(true);
    assert.equal(opts.headers.apikey,env.SUPABASE_SERVICE_ROLE_KEY);
    if(u.includes("studio_invites")) {
      assert.equal(new URL(u).searchParams.get("email"),"eq.pessoa@example.com");
      return mock([{expires_at:null}]);
    }
    assert.equal(new URL(u).searchParams.get("user_id"),"eq."+userId);
    return mock([]);
  });
  assert.deepEqual((await (await app(get("/api/conta",signedUser))).json()).acesso,{tipo:"convite",ate:null});
});
test("roteiro usa a chave do Estúdio, exige acesso e respeita a cota", async () => {
  let liberado = false;
  let cota = "ok";
  let chamadas = 0;
  const modelos = [];
  const chave = "gemini.chave-ficticia+para/teste=";
  const projeto = {titulo:"Família",sinopse:"Uma história curta",legenda:"Parte 1",cenas:Array.from({length:3},() => ({titulo:"Cena",falas:"Oi",imagem:"Retrato",video:"Movimento"}))};
  const app = createPortal({...env,STUDIO_GEMINI_API_KEY:` ${chave}\n`}, async (url, opts) => {
    if (url.includes("/auth/v1/user")) return newUser(true);
    if (url.includes("studio_invites")) return mock(liberado ? [{expires_at:null}] : []);
    if (url.includes("studio_orders")) return mock([]);
    if (url.endsWith("/rpc/studio_reserve_creation")) {
      assert.deepEqual(JSON.parse(opts.body),{p_account:userId,p_kind:"script"});
      return mock(cota);
    }
    assert.equal(opts.headers["x-goog-api-key"], chave);
    assert.equal(opts.headers.Authorization, undefined);
    assert.match(JSON.parse(opts.body).contents[0].parts[0].text, /Quantidade de cenas: 3/);
    chamadas++;
    modelos.push(new URL(url).pathname.split("/").at(-1));
    if (chamadas === 1) return Response.json({error:{status:"NOT_FOUND"}}, {status:404});
    return mock({candidates:[{content:{parts:[{text:JSON.stringify(projeto)}]}}]});
  });
  const enviar = cenas => app(post("/api/roteiro", {ideia:"Uma história de família", cenas}, {...signedUser,"x-gemini-key":"ignorar-chave-do-cliente"}));
  assert.equal((await enviar(3)).status, 403);
  liberado = true;
  assert.equal((await enviar(11)).status, 400);
  cota = "account";
  assert.equal((await enviar(3)).status, 429);
  cota = "ok";
  assert.deepEqual(await (await enviar(3)).json(), {projeto});
  assert.deepEqual(modelos,["gemini-3.5-flash-lite:generateContent","gemini-3.1-flash-lite:generateContent"]);
});
test("imagem OpenAI reserva cota própria e entrega WebP ao cartão", async () => {
  const chave = "openai-chave-ficticia-piloto";
  let cota = "global";
  let chamadas = 0;
  const app = createPortal({...env,STUDIO_OPENAI_API_KEY:chave}, async (url, opts) => {
    if (url.includes("/auth/v1/user")) return newUser(true);
    if (url.includes("studio_invites")) return mock([{expires_at:null}]);
    if (url.includes("studio_orders")) return mock([]);
    if (url.endsWith("/rpc/studio_reserve_openai_image")) {
      assert.deepEqual(JSON.parse(opts.body),{p_account:userId});
      return mock(cota);
    }
    assert.equal(url,"https://api.openai.com/v1/images/generations");
    assert.equal(opts.headers.Authorization,`Bearer ${chave}`);
    assert.equal(JSON.parse(opts.body).size,"720x1280");
    chamadas++;
    return mock({data:[{b64_json:"AQID"}]});
  });
  const gerar = () => app(post("/api/cena",{ideia:"Cena de uma novela"},signedUser));
  assert.equal((await gerar()).status,429);
  cota = "ok";
  const resultado = await gerar();
  assert.equal(resultado.headers.get("content-type"),"image/webp");
  assert.deepEqual([...new Uint8Array(await resultado.arrayBuffer())],[1,2,3]);
  assert.equal(chamadas,1);
});

test("lote por link exige acesso e encaminha o identificador verificado ao serviço", async () => {
  const token = "segredo-dos-clipes-so-para-teste-01234";
  const worker = "https://clipes.example.com";
  const lote = "7".repeat(32);
  let permitido = false;
  const api = createPortal({...env,CLIP_WORKER_URL:worker,CLIP_WORKER_TOKEN:token}, async (url, opts) => {
    if (url.includes("/auth/v1/user")) return newUser(true);
    if (url.includes("studio_invites")) return mock(permitido ? [{expires_at:null}] : []);
    if (url.includes("studio_orders")) return mock([]);
    assert.equal(opts.headers.Authorization,"Bearer "+token);
    assert.equal(opts.headers["X-Studio-Account"],userId);
    if (url === worker+"/jobs") return Response.json({id:lote},{status:202});
    assert.equal(url,`${worker}/jobs/${lote}/video-1-clipe-1.mp4`);
    assert.equal(opts.headers.Range,"bytes=0-2999999");
    return new Response(new Uint8Array([1,2]),{status:206,headers:{"Content-Range":"bytes 0-1/2"}});
  });
  const dados = {tipo:"perfil",url:"https://www.tiktok.com/@teste",direitos:true};
  assert.equal((await api(post("/api/clipes-iniciar",dados,signedUser))).status,403);
  permitido = true;
  assert.equal((await api(post("/api/clipes-iniciar",{...dados,direitos:false},signedUser))).status,400);
  assert.deepEqual(await (await api(post("/api/clipes-iniciar",dados,signedUser))).json(),{id:lote});
  const clipe = await api(get(`/api/clipes-arquivo?id=${lote}&nome=video-1-clipe-1.mp4`,signedUser));
  assert.equal(clipe.status,206);
  assert.deepEqual([...new Uint8Array(await clipe.arrayBuffer())],[1,2]);
});

test("vídeo exige confirmação de custo e recupera o MP4 sem transmitir a chave ao armazenamento", async () => {
  const chave = "gemini-chave-ficticia-para-video";
  const app = createPortal(env, async (url, opts) => {
    if (url.includes("/auth/v1/user")) return newUser(true);
    if (url.includes("studio_invites")) return mock([{expires_at:null}]);
    if (url.includes("studio_orders")) return mock([]);
    if (url === "https://storage.googleapis.com/exemplo/clip.mp4") {
      assert.equal(opts.headers,undefined);
      return new Response(new Uint8Array([1,2,3]),{headers:{"Content-Type":"video/mp4"}});
    }
    assert.equal(opts.headers["x-goog-api-key"],chave);
    if (url.endsWith("/interactions")) {
      assert.deepEqual(JSON.parse(opts.body).response_format,{type:"video",aspect_ratio:"9:16",resolution:"360p",duration:"8s",delivery:"uri"});
      return mock({id:"v1_tarefa",status:"in_progress"});
    }
    if (url.endsWith("/interactions/v1_tarefa")) return mock({id:"v1_tarefa",status:"completed",steps:[{type:"model_output",content:[{type:"video",uri:"files/clip123"}]}]});
    if (url.endsWith("/files/clip123")) return mock({state:"ACTIVE"});
    assert.match(url,/\/files\/clip123:download/);
    return new Response(null,{status:302,headers:{Location:"https://storage.googleapis.com/exemplo/clip.mp4"}});
  });
  const headers = {...signedUser,"x-gemini-key":chave};
  assert.equal((await app(post("/api/video-gerar",{prompt:"Uma cena"},headers))).status,400);
  assert.deepEqual(await (await app(post("/api/video-gerar",{prompt:"Uma cena",aceitouCusto:true},headers))).json(),{id:"v1_tarefa"});
  assert.deepEqual(await (await app(get("/api/video-estado?id=v1_tarefa",headers))).json(),{id:"v1_tarefa",arquivo:"clip123"});
  const video = await app(get("/api/video-arquivo?id=clip123",headers));
  assert.deepEqual([...new Uint8Array(await video.arrayBuffer())],[1,2,3]);
});
test("Descobrir consulta vídeos recentes e resolve o identificador do perfil", async () => {
  const chave = "youtube-chave-ficticia-de-teste";
  const app = createPortal(env, async (url, opts) => {
    if (url.includes("/auth/v1/user")) return newUser(true);
    const recurso = new URL(url);
    assert.equal(recurso.hostname, "www.googleapis.com");
    assert.equal(opts.headers["x-goog-api-key"], chave);
    if (recurso.pathname.endsWith("/channels")) {
      assert.equal(recurso.searchParams.get("forHandle"), "@cozinha");
      return mock({items:[{id:"UC_cozinha"}]});
    }
    const canal = recurso.searchParams.get("channelId");
    assert.equal(recurso.searchParams.get("order"), canal ? "date" : "viewCount");
    if (canal) assert.equal(canal,"UC_cozinha");
    else assert.equal(recurso.searchParams.get("q"),"comida");
    return mock({items:[{id:{videoId:"Abcdefg1234"},snippet:{title:"Receita",channelTitle:"Cozinha"}}]});
  });
  for (const query of ["q=comida","perfil=%40cozinha"]) {
    const resposta = await app(get("/api/descobrir?"+query,{...signedUser,"x-youtube-key":chave}));
    assert.deepEqual((await resposta.json()).videos,[{id:"Abcdefg1234",titulo:"Receita",canal:"Cozinha"}]);
  }
});
test("preço vem do servidor e somente link sandbox pode ser entregue", async () => {
  let pref;
  const app=createPortal(env,async (u,opts)=>{
    if(u.includes("/auth/v1/user")) return newUser(true);
    if(u.endsWith("/checkout/preferences")) {
      pref=JSON.parse(opts.body);
      return mock({sandbox_init_point:"https://sandbox.mercadopago.com.br/checkout?pref_id=fake",init_point:"https://www.mercadopago.com.br/"});
    }
    if(opts.method==="POST") return new Response(null,{status:201});
    if(opts.method==="PATCH") return mock([{...order,...JSON.parse(opts.body)}]);
    if(u.includes("studio_orders?") && new URL(u).searchParams.has("id")) return mock([order]);
    return mock([]);
  });
  const r=await app(post("/api/checkout",{pedido:id,plano:"mensal",preco:1},signedUser));
  assert.equal(r.status,200);
  assert.match((await r.json()).url,/^https:\/\/sandbox\.mercadopago/);
  assert.equal(pref.items[0].unit_price,10);
  assert.equal(pref.payment_methods.installments,1);
  assert.equal(pref.external_reference,id);
  assert.equal((await app(post("/api/checkout",{pedido:id},{...signedUser,Origin:"https://outra.example"}))).status,403);
});
test("o vitalício usa o preço do servidor e só libera após confirmação", async () => {
  let pending;
  let paid = false;
  const app = createPortal(env, async (u, opts) => {
    if (u.includes("/auth/v1/user")) return newUser(true);
    if (u.endsWith("/checkout/preferences")) {
      assert.equal(JSON.parse(opts.body).items[0].unit_price, 24.90);
      return mock({sandbox_init_point:"https://sandbox.mercadopago.com.br/checkout?pref_id=fake"});
    }
    if (opts.method === "POST") {
      pending = JSON.parse(opts.body);
      return new Response(null, {status:201});
    }
    if (opts.method === "PATCH") return mock([{ ...pending, ...JSON.parse(opts.body) }]);
    if (u.includes("studio_invites")) return mock([]);
    if (new URL(u).searchParams.has("id")) return mock([{ ...order, ...pending }]);
    return mock(paid ? [{...pending, studio_payments:[{approved_at:payment.date_approved}]}] : []);
  });
  assert.equal((await app(post("/api/checkout",{pedido:id,plano:"toString"},signedUser))).status,400);
  assert.equal((await app(post("/api/checkout",{pedido:id,plano:"vitalicio",valor:1},signedUser))).status,200);
  assert.equal(pending.amount_cents,2490);
  assert.equal(pending.access_days,null);
  assert.equal((await (await app(get("/api/conta",signedUser))).json()).acesso,null);
  paid = true;
  assert.deepEqual((await (await app(get("/api/conta",signedUser))).json()).acesso,{ tipo:"teste", plano:"vitalicio", ate:null });
});
test("webhook exige assinatura correta e consulta o provedor antes de conceder", async () => {
  const ts="1760000000000";
  const v1=createHmac("sha256",secret).update("id:"+provider+";request-id:pedido-123;ts:"+ts+";").digest("hex");
  const headers={"x-signature":"ts="+ts+",v1="+v1,"x-request-id":"pedido-123"};
  const path="/api/mp-webhook?data.id="+provider;
  const payload={type:"payment",data:{id:provider},status:"approved"};
  const writes=[];
  const app=createPortal(env,async(u,opts)=>{
    if(u.includes("/v1/payments/")) return mock(payment);
    if(u.includes("rpc/studio_record_payment")) {
      writes.push(JSON.parse(opts.body)); return new Response(null,{status:204});
    }
    return mock([order]);
  });
  assert(!verificarAssinatura(post(path,payload),provider,secret));
  assert.equal((await app(post(path,payload))).status,401);
  assert.equal((await app(post(path,payload,headers))).status,200);
  assert.equal(writes[0].p_status,"approved");
  assert.equal(writes[0].p_order_id,order.id);
  assert.equal(writes.length,1);
  assert(!conciliarPagamento({...payment,live_mode:true},order,"9944",provider));
  assert(!conciliarPagamento({...payment,transaction_amount:1},order,"9944",provider));
  assert(!conciliarPagamento({...payment,collector_id:8899},order,"9944",provider));
  assert.equal(conciliarPagamento({...payment,status:"refunded"},order,"9944",provider).p_status,"inactive");
});

test("produção concilia exclusivamente pagamentos reais com o pedido e a chave de produção", async () => {
  const prodSecret = "assinatura-producao-ficticia";
  const prodToken = "APP_USR-producao-ficticia";
  const path = "/api/mp-webhook-producao?data.id=" + provider;
  const ts = "1760000000000";
  const event = {type:"payment", data:{id:provider}};
  const request = key => post(path,event,{
    "x-request-id":"checkout-producao",
    "x-signature":"ts="+ts+",v1="+createHmac("sha256",key).update("id:"+provider+";request-id:checkout-producao;ts:"+ts+";").digest("hex"),
  });
  const writes = [];
  let live = false;
  let sellerId = 8899;
  const app = createPortal({...env,CHECKOUT_MODE:"off",MP_PROD_ACCESS_TOKEN:prodToken,
    MP_PROD_WEBHOOK_SECRET:prodSecret}, async (url,opts) => {
    if (url === "https://api.mercadopago.com/users/me") {
      assert.equal(opts.headers.Authorization,"Bearer "+prodToken);
      return mock({id:sellerId});
    }
    if (url.includes("/v1/payments/")) {
      assert.equal(opts.headers.Authorization,"Bearer "+prodToken);
      return mock({...payment,live_mode:live});
    }
    if (url.includes("/rpc/")) { writes.push(JSON.parse(opts.body)); return new Response(null,{status:204}); }
    assert.equal(new URL(url).searchParams.get("mode"),"eq.production");
    return mock([order]);
  });
  assert.equal((await app(request(secret))).status,401);
  assert.equal((await app(request(prodSecret))).status,200);
  assert.equal(writes.length,0);
  live = true;
  assert.equal((await app(request(prodSecret))).status,200);
  assert.equal(writes.length,0);
  sellerId = 9944;
  assert.equal((await app(request(prodSecret))).status,200);
  assert.equal(writes[0].p_status,"approved");
});
