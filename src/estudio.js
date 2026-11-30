import { abrirBiblioteca } from "./biblioteca.js";
import { cortarArquivo } from "./corte-arquivo.js";
import trends from "./trends.json";

const $ = id => document.getElementById(id);
const estudio = $("estudio-web");

export function abrirEstudio(conta, voltar, requisitar) {
  const sessao = new AbortController();
  const {signal} = sessao;
  const adicionar = abrirBiblioteca(conta,signal);
  const abas = [["aba-cortes", "painel-clipes"], ["aba-monetizar", "guia-monetizar"], ["aba-trends", "painel-trends"], ["aba-bonus", "painel-bonus"]];
  const selecionar = id => {
    for (const [aba,painel] of abas) {
      $(painel).hidden = aba !== id;
      $(aba).setAttribute("aria-pressed",String(aba === id));
    }
    $("titulo-estudio").textContent = $(id).textContent;
  };
  abas.forEach(([id]) => {
    $(id).onclick = () => {
      selecionar(id);
      $("titulo-estudio").focus({preventScroll:true});
      window.scrollTo(0,0);
    };
  });
  configurarClipes(requisitar,adicionar,signal);
  renderizarTrends();

  $("fechar-estudio").onclick = () => {
    sessao.abort();
    estudio.hidden = true;
    $("portal-publico").hidden = false;
    voltar();
  };
  selecionar("aba-cortes");
  $("portal-publico").hidden = true;
  estudio.hidden = false;
  window.scrollTo(0,0);
  $("titulo-estudio").focus({preventScroll:true});
}

function renderizarTrends() {
  const lista = $("lista-trends");
  lista.replaceChildren();
  for (const {plataforma,categoria,titulo,dica,url} of trends) {
    const cartao = document.createElement("article");
    cartao.className = "trend-cartao";
    const grupo = document.createElement("span");
    grupo.textContent = `${plataforma} · ${categoria}`;
    const nome = document.createElement("h3");
    nome.textContent = titulo;
    const resumo = document.createElement("p");
    resumo.textContent = dica;
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Assistir ao vídeo ↗";
    cartao.append(grupo,nome,resumo,link);
    lista.append(cartao);
  }
}

function configurarClipes(requisitar, adicionar, signal) {
  const form = $("form-corte");
  const botao = $("gerar-corte");
  const status = $("status-corte");
  const campo = $("link-clipe");
  const arquivo = $("arquivo-clipe");
  const modo = $("modo-corte");
  const ativo = () => form.elements["origem-clipe"].value;
  let lote;
  let ocupado = false;
  const salvarEstado = () => {
    const perfil = ativo() === "perfil";
    const local = ativo() === "arquivo";
    const inteiro = modo.value === "inteiro";
    $("rotulo-link-clipe").textContent = perfil ? "Link do perfil" : "Link do vídeo";
    campo.placeholder = perfil ? "https://www.tiktok.com/@perfil" : "https://www.youtube.com/watch?v=…";
    $("campo-link-clipe").hidden = campo.disabled = local;
    $("campo-arquivo-clipe").hidden = arquivo.disabled = !local;
    $("ajuda-link-clipe").textContent = local ? "O navegador divide o vídeo automaticamente. Mantenha esta aba aberta até o fim." : perfil ? "TikTok ou YouTube. O Estúdio sorteia vídeos públicos recentes." :
      "Cole o link de um vídeo público do YouTube, TikTok, Instagram ou Facebook.";
    $("campo-quantidade").hidden = $("quantidade-clipes").disabled = !perfil;
    $("campo-duracao").hidden = $("duracao-corte").disabled = inteiro;
  };
  form.onchange = salvarEstado;
  form.reset();
  salvarEstado();
  signal.addEventListener("abort",() => { status.textContent = ""; botao.disabled = false; },{once:true});
  form.onsubmit = async event => {
    event.preventDefault();
    if (ocupado) return;
    const dados = {
      tipo:ativo(),url:campo.value.trim(),quantidade:$("quantidade-clipes").valueAsNumber,
      segundos:modo.value === "inteiro" ? 0 : $("duracao-corte").valueAsNumber,
      maximo:$("maximo-original").valueAsNumber,direitos:$("direitos-clipes").checked,
    };
    const assinatura = JSON.stringify(dados);
    if (lote?.assinatura !== assinatura) lote = {assinatura,recebidos:new Set()};
    ocupado = true;
    botao.disabled = true;
    status.textContent = "Enviando o link para processamento…";
    try {
      if (dados.tipo === "arquivo") {
        status.textContent = "Gerando cortes no navegador. Mantenha esta aba aberta.";
        const total = await cortarArquivo(arquivo.files[0],dados.segundos,dados.maximo,signal,adicionar);
        status.textContent = `${total} arquivo(s) disponível(is) na biblioteca.`;
        return;
      }
      if (!lote.id) ({id:lote.id} = await requisitar("/api/clipes-iniciar",dados,signal));
      const prazo = Date.now() + 12 * 60 * 1000;
      let resultado;
      while (Date.now() < prazo) {
        signal.throwIfAborted();
        resultado = await requisitar("/api/clipes-estado",{id:lote.id},signal);
        if (resultado.estado === "pronto") break;
        if (resultado.estado === "erro") {
          lote = undefined;
          throw Error(resultado.erro || "O servidor não conseguiu cortar esses vídeos.");
        }
        status.textContent = resultado.estado === "fila" ? "Seu lote está na fila." : "Baixando os vídeos e gerando os clipes…";
        await new Promise(resolve => setTimeout(resolve,5500));
      }
      if (resultado?.estado !== "pronto") throw Error("O lote ainda está rodando. Use Gerar clipes para consultar o mesmo lote.");
      for (const [indice,item] of resultado.arquivos.entries()) {
        if (lote.recebidos.has(item.nome)) continue;
        status.textContent = `Recebendo clipe ${indice + 1} de ${resultado.arquivos.length}…`;
        const partes = [];
        let inicio = 0;
        let total;
        do {
          const parte = await requisitar("/api/clipes-arquivo",{id:lote.id,nome:item.nome,inicio},signal);
          if (!parte.blob.size || (total !== undefined && total !== parte.total)) throw Error("O clipe chegou incompleto.");
          partes.push(parte.blob);
          inicio += parte.blob.size;
          total = parte.total;
        } while (inicio < total);
        if (inicio !== total) throw Error("O clipe chegou incompleto.");
        signal.throwIfAborted();
        const titulo = item.titulo.replace(/[<>:"/\\|?*\x00-\x1f]/g," ").trim().slice(0,80) || "Clipe";
        adicionar(new Blob(partes,{type:"video/mp4"}),`${titulo} - ${item.nome}`);
        lote.recebidos.add(item.nome);
      }
      status.textContent = `${resultado.arquivos.length} clipes adicionados à biblioteca.`;
      lote = undefined;
    } catch (erro) {
      if (!signal.aborted) status.textContent = dados.tipo === "arquivo" ? erro.message : `${erro.message} Se você tem o vídeo, use Arquivo de vídeo para cortá-lo automaticamente.`;
    } finally {
      ocupado = false;
      if (!signal.aborted) botao.disabled = false;
    }
  };
}
