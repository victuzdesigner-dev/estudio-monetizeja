import { createClient } from "@supabase/supabase-js";
import "./portal.css";
import { abrirEstudio } from "./estudio.js";

const $ = id => document.getElementById(id);
const dialog = $("painel-conta");
const date = new Intl.DateTimeFormat("pt-BR", { timeZone:"America/Sao_Paulo" });
const url = new URL(location.href);
const voltouDoCheckout = url.searchParams.has("retorno");
const retornoDaConta = url.searchParams.has("code") || url.searchParams.has("error");
const demo = location.hostname === "127.0.0.1" && document.documentElement.dataset.preview === "local";
const base = location.origin + "/";
const msg = (texto = "") => { $("progresso").textContent = texto; };
let cliente;
let conta;
let configurado = false;
let modo = "entrar";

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
  const { acesso } = conta;
  $("abrir-estudio").hidden = !acesso;
  $("estado").textContent = acesso ? "Acesso liberado" : "Acesso aguardando liberação";
  $("validade").textContent = acesso?.ate
    ? "Válido até " + date.format(new Date(acesso.ate)) + "."
    : acesso ? "Acesso sem vencimento." : "Entre com o mesmo e-mail informado no WhatsApp.";
  $("comprar").hidden = Boolean(acesso);
}

function abrir(metodo = "entrar") {
  modo = metodo;
  renderizar();
  if (demo) msg("Demonstração local. A conta e os pagamentos são simulados.");
  else if (!configurado) msg("O cadastro será ativado quando o portal for ligado ao Supabase.");
  else if (!conta) msg(modo === "cadastro" ? "Use sua conta Google ou confirme seu e-mail." : "Entre com Google ou com um link enviado por e-mail.");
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
$("trocar-plano").onclick = () => dialog.close();
function entrarNoEstudio() {
  if (!conta?.acesso || !$("estudio-web").hidden) return;
  if (voltouDoCheckout) history.replaceState(null, "", "/");
  dialog.close();
  abrirEstudio(conta.email, () => abrir(), async () => {
    await atualizar();
    return Boolean(conta?.acesso);
  }, async (rota, dados, chave, signal) => {
    if (demo) throw new Error("Entre no portal publicado para processar links ou gerar cenas.");
    if (rota === "/api/clipes-iniciar") return autenticado(rota,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(dados),signal});
    if (rota === "/api/clipes-estado") return autenticado(`${rota}?${new URLSearchParams(dados)}`,{signal});
    if (rota === "/api/clipes-arquivo") {
      const {data} = await cliente.auth.getSession();
      if (!data.session) throw Error("Entre novamente no portal.");
      const arquivo = await fetch(`${rota}?${new URLSearchParams(dados)}`,{headers:{Authorization:`Bearer ${data.session.access_token}`},signal});
      if (!arquivo.ok) throw Error((await arquivo.json()).erro || "Não consegui receber o clipe.");
      const total = Number(arquivo.headers.get("content-range")?.split("/")[1]);
      if (arquivo.status !== 206 || !Number.isSafeInteger(total) || total < 1) throw Error("O clipe chegou em um formato inválido.");
      return {blob:await arquivo.blob(),total};
    }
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
  if (conta?.acesso) entrarNoEstudio();
  else if (conta) msg("Ainda não há liberação para este e-mail.");
};
$("sair").onclick = async () => {
  if (demo) sessionStorage.removeItem("monetize-preview");
  else {
    const { error } = await cliente.auth.signOut({ scope:"local" });
    if (error) { msg("Não consegui sair da conta. Tente novamente."); return; }
  }
  await atualizar();
  abrir();
  msg("Você saiu da conta.");
};

$("demo-entrar").onclick = async () => {
  sessionStorage.setItem("monetize-preview", JSON.stringify({ email:"criador@example.com", checkout:false, acesso:{tipo:"convite",ate:null} }));
  await atualizar();
  entrarNoEstudio();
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
    if (conta?.acesso) {
      entrarNoEstudio();
      return;
    }
    if (conta || dialog.open || voltouDoCheckout || retornoDaConta) abrir(modo);
    if (retornoDaConta && !conta) msg("Não foi possível confirmar a sessão. Solicite outro link ou entre com Google.");
  } catch {
    if (dialog.open) msg("O portal não respondeu. Tente novamente mais tarde.");
  }
}

iniciar();
