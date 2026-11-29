import { configurarCriacao, configurarDescoberta } from "./criacao.js";
import { configurarMontagem } from "./montagem.js";
import { abrirBiblioteca } from "./biblioteca.js";

const $ = id => document.getElementById(id);
const estudio = $("estudio-web");

export function abrirEstudio(conta, voltar, verificarAcesso, requisitar) {
  const sessao = new AbortController();
  const {signal} = sessao;
  const adicionar = abrirBiblioteca(conta,signal);
  const abas = [
    ["aba-cortes", "painel-clipes"], ["aba-criacao", "form-criacao"],
    ["aba-descobrir", "form-descobrir"], ["aba-montagem", "form-montagem"],
  ];
  const selecionar = id => {
    for (const [aba,painel] of abas) {
      $(painel).hidden = aba !== id;
      $(aba).setAttribute("aria-pressed",String(aba === id));
    }
    $("titulo-estudio").textContent = $(id).textContent;
  };
  abas.forEach(([id]) => { $(id).onclick = () => selecionar(id); });
  configurarMontagem(verificarAcesso,signal);
  configurarCriacao(requisitar,signal);
  configurarDescoberta(requisitar,signal);
  configurarClipes(requisitar,adicionar,signal);

  $("fechar-estudio").onclick = () => {
    sessao.abort();
    for (const id of ["form-criacao","form-descobrir"]) $(id).reset();
    $("resultado-criacao").hidden = true;
    $("gerar-roteiro").disabled = false;
    $("status-criacao").textContent = "";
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

function configurarClipes(requisitar, adicionar, signal) {
  const form = $("form-corte");
  const botao = $("gerar-corte");
  const fechar = $("fechar-lote");
  const status = $("status-corte");
  const campo = $("link-clipe");
  const modo = $("modo-corte");
  const ativo = () => form.elements["origem-clipe"].value;
  let lote;
  let ocupado = false;
  const salvarEstado = () => {
    const perfil = ativo() === "perfil";
    const inteiro = modo.value === "inteiro";
    $("rotulo-link-clipe").textContent = perfil ? "Link do perfil" : "Link do vídeo";
    campo.placeholder = perfil ? "https://www.tiktok.com/@perfil" : "https://www.youtube.com/watch?v=…";
    $("ajuda-link-clipe").textContent = perfil ? "TikTok ou YouTube. O Estúdio sorteia vídeos públicos recentes." :
      "Cole o link de um vídeo público do YouTube, TikTok, Instagram ou Facebook.";
    $("campo-quantidade").hidden = $("quantidade-clipes").disabled = !perfil;
    $("campo-duracao").hidden = $("duracao-corte").disabled = inteiro;
  };
  form.onchange = salvarEstado;
  form.reset();
  salvarEstado();
  form.hidden = true;
  $("novo-lote").onclick = () => { form.hidden = false; campo.focus(); };
  fechar.onclick = () => { form.hidden = true; $("novo-lote").focus(); };
  signal.addEventListener("abort",() => { status.textContent = ""; form.hidden = true; botao.disabled = false; },{once:true});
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
      if (!lote.id) ({id:lote.id} = await requisitar("/api/clipes-iniciar",dados,"",signal));
      const prazo = Date.now() + 12 * 60 * 1000;
      let resultado;
      while (Date.now() < prazo) {
        signal.throwIfAborted();
        resultado = await requisitar("/api/clipes-estado",{id:lote.id},"",signal);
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
          const parte = await requisitar("/api/clipes-arquivo",{id:lote.id,nome:item.nome,inicio},"",signal);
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
      form.hidden = true;
    } catch (erro) {
      if (!signal.aborted) status.textContent = erro.message;
    } finally {
      ocupado = false;
      if (!signal.aborted) botao.disabled = false;
    }
  };
}
