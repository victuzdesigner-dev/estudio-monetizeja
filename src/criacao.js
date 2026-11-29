import { gerarNoFlow } from "./flow-conector.js";

const $ = id => document.getElementById(id);

export function configurarCriacao(requisitar, signal, receberVideos) {
  const status = $("status-criacao");
  const lista = $("lista-cenas");
  const urls = new Set();
  const limpar = () => {
    urls.forEach(url => URL.revokeObjectURL(url));
    urls.clear();
    lista.replaceChildren();
  };
  signal.addEventListener("abort", limpar, {once:true});
  const gerar = $("gerar-roteiro");
  const gerarImagens = $("gerar-imagens");
  const gerarVideos = $("gerar-episodio-flow");
  gerarImagens.disabled = false;
  gerarImagens.hidden = true;
  gerarVideos.disabled = false;
  $("form-criacao").onsubmit = async event => {
    event.preventDefault();
    gerar.disabled = true;
    gerarImagens.disabled = true;
    gerarVideos.disabled = true;
    let imagensIniciadas = false;
    status.textContent = "Gerando roteiro com o Gemini…";
    try {
      const { projeto } = await requisitar("/api/roteiro", {ideia:$("ideia-novelinha").value, cenas:$("cenas-novelinha").valueAsNumber}, "", signal);
      signal.throwIfAborted();
      limpar();
      $("titulo-novelinha").textContent = projeto.titulo;
      $("sinopse-novelinha").textContent = projeto.sinopse;
      $("legenda-novelinha").value = projeto.legenda;
      const cartoes = projeto.cenas.map((cena, index) => {
        const item = document.createElement("li");
        const titulo = document.createElement("h4");
        const falas = document.createElement("p");
        const imagem = document.createElement("img");
        const quadro = document.createElement("div");
        const aviso = document.createElement("span");
        const corpo = document.createElement("div");
        const acoes = document.createElement("div");
        const numero = document.createElement("span");
        const baixar = document.createElement("a");
        const prompt = document.createElement("textarea");
        const copiar = document.createElement("button");
        const flow = document.createElement("a");
        item.className = "cena-cartao";
        quadro.className = "cena-quadro";
        corpo.className = "cena-corpo";
        acoes.className = "cena-acoes";
        numero.className = "cena-numero";
        numero.textContent = `Cena ${index + 1}`;
        aviso.className = "cena-espera";
        aviso.textContent = "Aguardando imagem";
        titulo.textContent = cena.titulo;
        falas.textContent = cena.falas;
        imagem.alt = `Imagem da cena ${index + 1}`;
        imagem.hidden = baixar.hidden = true;
        baixar.textContent = "Baixar imagem";
        prompt.value = cena.video;
        prompt.rows = 3;
        prompt.setAttribute("aria-label", `Prompt do Flow para a cena ${index + 1}`);
        copiar.type = "button";
        copiar.textContent = "Copiar prompt";
        copiar.onclick = async () => {
          try { await navigator.clipboard.writeText(prompt.value); copiar.textContent = "Copiado"; }
          catch { prompt.select(); }
        };
        flow.href = "https://flow.google.com/";
        flow.target = "_blank";
        flow.rel = "noopener noreferrer";
        flow.textContent = "Abrir Google Flow";
        quadro.append(imagem, aviso, numero);
        acoes.append(copiar, baixar, flow);
        corpo.append(titulo, falas, prompt, acoes);
        item.append(quadro, corpo);
        lista.append(item);
        return { cena, imagem, baixar, aviso };
      });
      gerarVideos.onclick = async () => {
        gerar.disabled = gerarImagens.disabled = gerarVideos.disabled = true;
        status.textContent = "Conectando ao projeto aberto no Flow…";
        try {
          const arquivos = await gerarNoFlow(cartoes.map(({cena}) => cena.video), texto => { status.textContent = texto; }, signal);
          status.textContent = "Vídeos recebidos do Flow.";
          receberVideos(arquivos);
        } catch (erro) {
          if (!signal.aborted) status.textContent = erro.message;
        } finally {
          if (!signal.aborted) {
            gerar.disabled = gerarVideos.disabled = false;
            gerarImagens.disabled = cartoes.every(c => !c.imagem.hidden);
          }
        }
      };
      gerarImagens.onclick = async () => {
        gerar.disabled = gerarImagens.disabled = gerarVideos.disabled = true;
        try {
          for (const [indice, {cena, imagem, baixar, aviso}] of cartoes.entries()) {
            if (!imagem.hidden) continue;
            signal.throwIfAborted();
            status.textContent = `Gerando imagem ${indice + 1} de ${cartoes.length}…`;
            aviso.textContent = "Gerando imagem…";
            let blob;
            try {
              blob = await requisitar("/api/cena", {ideia:cena.imagem.slice(0,2500)}, "", signal);
            } catch (erro) {
              aviso.textContent = "Imagem indisponível";
              throw erro;
            }
            signal.throwIfAborted();
            const url = URL.createObjectURL(blob);
            urls.add(url);
            imagem.src = baixar.href = url;
            baixar.download = `cena-${indice + 1}.${blob.type.split("/")[1]}`;
            imagem.hidden = baixar.hidden = false;
            aviso.hidden = true;
          }
          status.textContent = "Imagens prontas para usar no Flow.";
        } catch (error) {
          if (!signal.aborted) status.textContent = error.message;
        } finally {
          if (!signal.aborted) {
            gerar.disabled = false;
            gerarVideos.disabled = false;
            gerarImagens.disabled = cartoes.every(c => !c.imagem.hidden);
            gerarImagens.hidden = gerarImagens.disabled;
          }
        }
      };
      $("resultado-criacao").hidden = false;
      imagensIniciadas = true;
      await gerarImagens.onclick();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted && !imagensIniciadas) gerar.disabled = gerarImagens.disabled = gerarVideos.disabled = false;
    }
  };
}

export function configurarDescoberta(requisitar, signal) {
  const lista = $("lista-descobrir");
  const status = $("status-descobrir");
  const form = $("form-descobrir");
  const botao = form.querySelector("button");
  signal.addEventListener("abort", () => { lista.replaceChildren(); status.textContent = ""; botao.disabled = false; }, {once:true});
  form.onsubmit = async event => {
    event.preventDefault();
    const q = $("nicho-estudio").value.trim();
    const perfil = $("perfil-estudio").value.trim();
    if (!q && !perfil) { status.textContent = "Escolha um nicho ou informe um perfil."; return; }
    botao.disabled = true;
    lista.replaceChildren();
    status.textContent = "Buscando vídeos no YouTube…";
    try {
      const {videos} = await requisitar("/api/descobrir",{q,perfil},$("chave-youtube").value.trim(),signal);
      signal.throwIfAborted();
      for (const video of videos) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        const thumb = document.createElement("img");
        const titulo = document.createElement("span");
        thumb.src = `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`;
        thumb.alt = "";
        thumb.loading = "lazy";
        titulo.textContent = `${video.titulo} · ${video.canal}`;
        link.href = `https://www.youtube.com/watch?v=${video.id}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.append(thumb,titulo);
        item.append(link);
        lista.append(item);
      }
      status.textContent = videos.length ? (perfil ? "Vídeos recentes do perfil" : "Vídeos mais vistos entre os publicados nos últimos 14 dias") : "Nenhum vídeo encontrado.";
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally { if (!signal.aborted) botao.disabled = false; }
  };
}
