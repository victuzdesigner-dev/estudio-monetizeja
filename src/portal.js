import { createClient } from "@supabase/supabase-js";
import { planoPorCodigo } from "../planos.mjs";
import "./portal.css";
import { abrirEstudio } from "./estudio.js";

const $ = id => document.getElementById(id);
const dialog = $("painel-conta");
const money = new Intl.NumberFormat("pt-BR", { style:"currency", currency:"BRL" });
const date = new Intl.DateTimeFormat("pt-BR", { timeZone:"America/Sao_Paulo" });
const url = new URL(location.href);
const voltouDoCheckout = url.searchParams.has("retorno");
const retornoDaConta = url.searchParams.has("code") || url.searchParams.has("error");
const demo = location.hostname === "127.0.0.1" && document.documentElement.dataset.preview === "local";
const pedidos = new Map();
const base = location.origin + "/";
const msg = (texto = "") => { $("progresso").textContent = texto; };
let cliente;
let conta;
let configurado = false;
let modo = "entrar";

function lembrarPlano(codigo) {
  if (planoPorCodigo(codigo)) sessionStorage.setItem("monetize-plano", codigo);
}
function codigoSelecionado() {
  return sessionStorage.getItem("monetize-plano");
}

async function consultar(path, init = {}) {
  const response = await fetch(path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.erro || "Tente novamente.");
  return data;
}
async function autenticado(path, options = {}) {
  const { data } = await cliente.auth.getSession();
  if (!data.session) throw new Error("Entre novamente para verificar o acesso.");
  return consultar(path, {
    ...options, headers:{ ...options.headers, Authorization:"Bearer " + data.session.access_token }
  });
}

function renderizar() {
  const logado = Boolean(conta);
  $("menu-conta").textContent = logado ? "Minha conta" : "Entrar";
  $("titulo-conta").textContent = logado ? "Minha conta" : modo === "cadastro" ? "Criar conta" : "Entrar";
  $("entrar").hidden = logado || demo || !configurado;
  $("demo-conta").hidden = logado || !demo;
  $("conta-logada").hidden = !logado;
  $("trocar-modo").textContent = modo === "cadastro" ? "Já tenho conta" : "Criar uma conta";
  if (!logado) return;

  $("email-conta").textContent = conta.email;
  const { acesso, checkout } = conta;
  $("abrir-estudio").hidden = !acesso;
  const codigo = codigoSelecionado();
  const pendente = demo && conta.pagamentoPendente?.plano === codigo;
  $("estado").textContent = acesso ? (demo ? "Acesso de teste liberado" : acesso.tipo === "convite" ? "Acesso por convite" : acesso.tipo === "pagamento" ? "Pagamento confirmado" : "Pagamento de teste confirmado")
    : pendente ? "Pagamento pendente · acesso aguardando confirmação" : "Acesso aguardando liberação";
  $("validade").textContent = acesso?.ate
    ? "Válido até " + date.format(new Date(acesso.ate)) + "."
    : acesso ? "Acesso sem data de expiração." : pendente ? "O estúdio será liberado quando o pagamento for aprovado." : "Use o e-mail do seu convite ou escolha um plano.";
  const plano = planoPorCodigo(codigo);
  const podeComprar = !acesso || (acesso.ate && codigo === "vitalicio");
  $("comprar").hidden = Boolean(acesso && !acesso.ate);
  $("plano-selecionado").textContent = plano && podeComprar ? plano.nome + " · " + money.format(plano.centavos / 100) : "";
  $("checkout").hidden = !plano || !podeComprar || !checkout;
  $("demo-pagamentos").hidden = !demo || !plano || !podeComprar || pendente;
  $("checkout").textContent = demo ? (pendente ? "Simular aprovação" : "Simular pagamento")
    : conta.checkoutMode === "production" ? "Pagar com Pix ou cartão" : "Pagar com Pix ou cartão · teste";
}

function abrir(metodo = "entrar") {
  modo = metodo;
  renderizar();
  if (demo) msg("Demonstração local. A conta e os pagamentos são simulados.");
  else if (!configurado) msg("O cadastro será ativado quando o portal for ligado ao Supabase.");
  else if (!conta) msg(modo === "cadastro" ? "Use sua conta Google ou confirme seu e-mail." : "Entre com Google ou com um link enviado por e-mail.");
  else if (!conta.checkout) msg("O checkout está indisponível nesta instalação.");
  else msg("");
  if (!dialog.open) dialog.showModal();
}

async function atualizar() {
  if (demo) {
    const raw = sessionStorage.getItem("monetize-preview");
    conta = raw ? JSON.parse(raw) : null;
    renderizar();
    return;
  }
  if (!cliente) return;
  const { data } = await cliente.auth.getSession();
  if (!data.session) conta = null;
  else {
    try {
      conta = await autenticado("/api/conta");
    } catch (error) {
      conta = { email:data.session.user.email, checkout:false };
      renderizar();
      $("estado").textContent = "Não foi possível verificar seu acesso.";
      msg(error.message);
      return;
    }
  }
  renderizar();
}

document.querySelectorAll("[data-conta]").forEach(b => {
  b.onclick = () => abrir(b.dataset.conta);
});
document.querySelectorAll("[data-plano]").forEach(b => {
  b.onclick = () => { lembrarPlano(b.dataset.plano); abrir("cadastro"); };
});
$("trocar-plano").onclick = () => dialog.close();
function entrarNoEstudio() {
  if (!conta?.acesso) return;
  if (voltouDoCheckout) history.replaceState(null, "", "/");
  dialog.close();
  abrirEstudio(() => abrir(), async () => {
    await atualizar();
    return Boolean(conta?.acesso);
  }, async (rota, dados, chave, signal) => {
    if (demo) throw new Error("Entre no portal online para gerar com o Gemini.");
    if (rota === "/api/descobrir") return autenticado(`${rota}?${new URLSearchParams(dados)}`, {headers:{"x-youtube-key":chave}, signal});
    if (rota === "/api/video-estado") return autenticado(`${rota}?${new URLSearchParams(dados)}`, {headers:{"x-gemini-key":chave}, signal});
    const options = {
      method:"POST", headers:{"Content-Type":"application/json", "x-gemini-key":chave},
      body:JSON.stringify(dados), signal,
    };
    if (rota !== "/api/cena" && rota !== "/api/video-arquivo") return autenticado(rota, options);
    const { data } = await cliente.auth.getSession();
    if (!data.session) throw new Error("Entre novamente no portal.");
    const auth = {Authorization:"Bearer " + data.session.access_token};
    const resposta = rota === "/api/video-arquivo"
      ? await fetch(`${rota}?${new URLSearchParams(dados)}`, {headers:{...auth,"x-gemini-key":chave}, signal})
      : await fetch(rota, {...options, headers:{...options.headers, ...auth}});
    if (resposta.status === 202 && rota === "/api/video-arquivo") return null;
    if (!resposta.ok) throw new Error((await resposta.json()).erro || "Não foi possível gerar a imagem.");
    return resposta.blob();
  });
}
$("abrir-estudio").onclick = entrarNoEstudio;
$("trocar-modo").onclick = () => abrir(modo === "cadastro" ? "entrar" : "cadastro");
$("atualizar").onclick = async () => {
  await atualizar();
  if (voltouDoCheckout && ["pagamento", "teste"].includes(conta?.acesso?.tipo)) entrarNoEstudio();
  else if (conta?.acesso) msg("Seu acesso está liberado.");
  else if (conta?.checkout) msg("Aguardando a confirmação do Mercado Pago.");
};
$("sair").onclick = async () => {
  if (demo) sessionStorage.removeItem("monetize-preview");
  else {
    const { error } = await cliente.auth.signOut({ scope:"local" });
    if (error) { msg("Não consegui sair da conta. Tente novamente."); return; }
  }
  pedidos.clear();
  sessionStorage.removeItem("monetize-plano");
  await atualizar();
  abrir();
  msg("Você saiu da conta.");
};

$("demo-entrar").onclick = async () => {
  sessionStorage.setItem("monetize-preview", JSON.stringify({ email:"criador@example.com", checkout:true, acesso:null }));
  await atualizar();
};
$("checkout").onclick = async () => {
  const codigo = codigoSelecionado();
  const plano = planoPorCodigo(codigo);
  if (!plano) return;
  const button = $("checkout");
  button.disabled = true;
  try {
    if (demo) {
      if (conta.pagamentoPendente?.plano !== codigo) {
        const meio = document.querySelector('[name="demo-pagamento"]:checked').value;
        sessionStorage.setItem("monetize-preview", JSON.stringify({ ...conta, pagamentoPendente:{ plano:codigo, meio } }));
        await atualizar();
        msg(meio === "pix" ? "Pix de teste aguardando pagamento." : "Cartão de teste aguardando aprovação.");
        return;
      }
      const ate = plano.dias ? new Date(Date.now() + plano.dias * 86400000).toISOString() : null;
      const metodo = conta.pagamentoPendente.meio === "pix" ? "Pix" : "Cartão";
      sessionStorage.setItem("monetize-preview", JSON.stringify({ ...conta, pagamentoPendente:null, acesso:{ tipo:"teste", plano:codigo, ate } }));
      await atualizar();
      msg(metodo + " aprovado na simulação. Acesso de demonstração liberado.");
      return;
    }
    if (!pedidos.has(codigo)) pedidos.set(codigo, crypto.randomUUID());
    const result = await autenticado("/api/checkout", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({ pedido:pedidos.get(codigo), plano:codigo }),
    });
    location.assign(result.url);
  } catch (error) { msg(error.message); }
  finally { button.disabled = false; }
};

async function iniciar() {
  if (demo) { await atualizar(); return; }
  try {
    const config = await consultar("/api/config");
    if (!config.disponivel) return;
    cliente = createClient(config.supabaseUrl, config.publishableKey, { auth:{ flowType:"pkce" } });
    configurado = true;
    $("google").onclick = async () => {
      try {
        const { error } = await cliente.auth.signInWithOAuth({ provider:"google", options:{ redirectTo:base } });
        if (error) throw error;
      } catch { msg("Não consegui abrir o Google. Tente novamente."); }
    };
    $("email-form").onsubmit = async event => {
      event.preventDefault();
      const button = event.currentTarget.querySelector("button");
      button.disabled = true;
      try {
        const { error } = await cliente.auth.signInWithOtp({
          email:$("email").value.trim(), options:{ emailRedirectTo:base, shouldCreateUser:modo === "cadastro" },
        });
        if (error) throw error;
        msg("Abra o link enviado ao seu e-mail neste mesmo navegador.");
      } catch { msg("Não consegui enviar o link. Confira o endereço e se você já tem uma conta."); }
      finally { button.disabled = false; }
    };
    await atualizar();
    if (dialog.open || voltouDoCheckout || retornoDaConta) abrir(modo);
    if (retornoDaConta && !conta) msg("Não foi possível confirmar a sessão. Solicite outro link ou entre com Google.");
    if (voltouDoCheckout) {
      const confirmado = () => ["pagamento", "teste"].includes(conta?.acesso?.tipo);
      for (let tentativa = 0; tentativa < 36 && conta?.checkout && !confirmado(); tentativa++) {
        msg("Aguardando confirmação do pagamento. Você pode verificar o acesso a qualquer momento.");
        await new Promise(resolve => setTimeout(resolve, 5000));
        if (!dialog.open) break;
        await atualizar();
      }
      if (confirmado() && dialog.open) entrarNoEstudio();
    }
  } catch {
    if (dialog.open) msg("O portal não respondeu. Tente novamente mais tarde.");
  }
}

iniciar();
