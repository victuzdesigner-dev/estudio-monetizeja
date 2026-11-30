import { abrirBiblioteca } from "./biblioteca.js";
import { cortarArquivo } from "./corte-arquivo.js";
import { converterVertical, suportaVertical } from "./vertical.js";
import trends from "./trends.json";

const $ = id => document.getElementById(id);
const estudio = $("estudio-web");

export function abrirEstudio(conta, voltar, requisitar) {
  const sessao = new AbortController();
  const {signal} = sessao;
  const adicionar = abrirBiblioteca(conta,signal);
  const abas = [["aba-cortes", "painel-clipes"], ["aba-lives", "painel-lives"], ["aba-monetizar", "guia-monetizar"], ["aba-trends", "painel-trends"], ["aba-bonus", "painel-bonus"]];
  const selecionar = id => {
    for (const [aba,painel] of abas) {
      $(painel).hidden = aba !== id;
      $(aba).setAttribute("aria-pressed",String(aba === id));
    }
    $("titulo-estudio").textContent = $(id).querySelector("span").textContent;
  };
  abas.forEach(([id]) => {
    $(id).onclick = () => {
      selecionar(id);
      $("titulo-estudio").focus({preventScroll:true});
      window.scrollTo(0,0);
    };
  });
  configurarClipes(requisitar,adicionar,signal);
  configurarLives(requisitar,adicionar,signal,() => {
    selecionar("aba-cortes");
    $("cortes-resultados").scrollIntoView({behavior:"smooth"});
  });
  renderizarTrends();
  configurarCopiar();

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

const svg = (id, classe = "mz-i") => {
  const ns = "http://www.w3.org/2000/svg";
  const icone = document.createElementNS(ns,"svg");
  icone.setAttribute("class",classe);
  icone.setAttribute("aria-hidden","true");
  const uso = document.createElementNS(ns,"use");
  uso.setAttribute("href",`#${id}`);
  icone.append(uso);
  return icone;
};
const el = (tag, classe, texto) => {
  const item = document.createElement(tag);
  if (classe) item.className = classe;
  if (texto !== undefined) item.textContent = texto;
  return item;
};

function renderizarTrends() {
  const lista = $("lista-trends");
  lista.replaceChildren();
  for (const {plataforma,categoria,titulo,dica,url} of trends) {
    const cartao = el("article","mz-trend");
    cartao.dataset.plataforma = plataforma.toLowerCase();
    const topo = el("div","mz-trend-topo");
    const rede = el("span","mz-rede",plataforma);
    topo.append(rede,el("span","mz-tag",categoria));
    const capa = el("div","mz-trend-capa");
    capa.append(svg("i-play","mz-i mz-trend-play"));
    const corpo = el("div","mz-trend-corpo");
    const observar = el("p","mz-trend-dica");
    observar.prepend(el("strong",undefined,"O que observar: "));
    observar.append(dica);
    const link = el("a","mz-botao");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append("Assistir ao vídeo ",svg("i-external"));
    corpo.append(el("h3",undefined,titulo),observar,link);
    cartao.append(topo,capa,corpo);
    lista.append(cartao);
  }
  const proxima = el("article","mz-trend mz-trend-breve");
  proxima.append(svg("i-calendar"),el("h3",undefined,"Novas referências toda semana"),el("p",undefined,"A seleção é atualizada pela equipe do Estúdio. Volte na próxima semana."));
  lista.append(proxima);
}

function configurarCopiar() {
  document.querySelectorAll("[data-copiar]").forEach(botao => {
    botao.onclick = async () => {
      const texto = botao.previousElementSibling?.textContent.trim() || "";
      try {
        await navigator.clipboard.writeText(texto);
        botao.textContent = "Copiado!";
      } catch {
        botao.textContent = "Selecione e copie";
      }
      setTimeout(() => { botao.textContent = "Copiar"; },1600);
    };
  });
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
      "Cole o link de um vídeo público do YouTube, TikTok, Instagram ou Facebook. Para lives e podcasts longos, use Cortes de lives.";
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
      const prazo = Date.now() + 40 * 60 * 1000;
      let resultado;
      while (Date.now() < prazo) {
        signal.throwIfAborted();
        resultado = await requisitar("/api/clipes-estado",{id:lote.id},signal);
        if (resultado.estado === "erro") {
          lote = undefined;
          throw Error(resultado.erro || "O servidor não conseguiu cortar esses vídeos.");
        }
        // Clips are downloaded as soon as each original finishes, while the others are still processing.
        for (const item of resultado.arquivos || []) {
          if (lote.recebidos.has(item.nome)) continue;
          status.textContent = `Recebendo clipe ${lote.recebidos.size + 1}…`;
          const arquivo = await fetch(item.url,{signal,cache:"no-store"});
          if (!arquivo.ok) throw Error("Não consegui receber o clipe. Clique em Gerar clipes para tentar de novo.");
          const blob = await arquivo.blob();
          if (!blob.size) throw Error("O clipe chegou incompleto.");
          signal.throwIfAborted();
          const titulo = item.titulo.replace(/[<>:"/\\|?*\x00-\x1f]/g," ").trim().slice(0,80) || "Clipe";
          adicionar(new Blob([blob],{type:"video/mp4"}),`${titulo} - ${item.nome}`);
          lote.recebidos.add(item.nome);
        }
        if (resultado.estado === "pronto") break;
        const recebidos = lote.recebidos.size ? ` ${lote.recebidos.size} clipe(s) já na biblioteca.` : "";
        status.textContent = (resultado.estado === "fila" ? "Seu lote está na fila." : resultado.etapa || "Baixando os vídeos e gerando os clipes…") + recebidos;
        await new Promise(resolve => setTimeout(resolve,3000));
      }
      if (resultado?.estado !== "pronto") throw Error("O lote ainda está rodando. Use Gerar clipes para consultar o mesmo lote.");
      status.textContent = `${lote.recebidos.size} clipes adicionados à biblioteca.`;
      lote = undefined;
    } catch (erro) {
      if (!signal.aborted) status.textContent = dados.tipo === "arquivo" ? erro.message : `${erro.message} Se você tem o vídeo, use Arquivo de vídeo para cortá-lo automaticamente.`;
    } finally {
      ocupado = false;
      if (!signal.aborted) botao.disabled = false;
    }
  };
}

const limparNome = texto => texto.replace(/[<>:"/\\|?*\x00-\x1f]/g," ").trim().slice(0,80) || "Clipe";
const tempoTexto = total => {
  const s = Math.max(0,Math.floor(total));
  const h = Math.floor(s/3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return h ? `${h}h${String(m).padStart(2,"0")}` : `${m}:${String(x).padStart(2,"0")}`;
};

function configurarLives(requisitar, adicionar, signal, verBiblioteca) {
  const form = $("form-lives");
  const botao = $("gerar-lives");
  const progresso = $("lv-progresso");
  const resultado = $("lv-resultado");
  const cards = $("lv-cards");
  const linha = $("lv-linha");
  const status = $("lv-status");
  const urls = [];
  let ocupado = false;
  signal.addEventListener("abort",() => urls.forEach(url => URL.revokeObjectURL(url)),{once:true});
  $("lv-ver-biblioteca").onclick = verBiblioteca;

  // 9:16 conversions run one at a time: each plays the clip in real time in this tab.
  const verticais = suportaVertical();
  let fila = Promise.resolve();
  const nomesLayout = {desfocado:"fundo desfocado",recorte:"recorte central"};
  const layoutEscolhido = () => form.elements["lv-layout"]?.value || $("lv-reels-barra").querySelector("input:checked").value;
  $("lv-reels-barra").hidden = !verticais;
  const converter = card => {
    const dados = card.lvDados;
    const layout = layoutEscolhido();
    if (!dados || card.dataset.convertendo) return fila;
    card.dataset.convertendo = layout;
    const botao = card.querySelector(".lv-reels-botao");
    const barra = card.querySelector(".lv-barra");
    const texto = card.querySelector(".lv-reels-texto");
    botao.disabled = true;
    barra.hidden = false;
    barra.firstChild.style.width = "0%";
    texto.textContent = "Na fila para converter…";
    fila = fila.then(async () => {
      try {
        signal.throwIfAborted();
        texto.textContent = `Convertendo em ${nomesLayout[layout]}…`;
        const {blob,extensao} = await converterVertical(dados.blob,layout,(progresso,pausado) => {
          barra.firstChild.style.width = `${Math.round(progresso * 100)}%`;
          texto.textContent = pausado ? "Pausado: volte para esta aba para continuar a conversão." :
            `Convertendo em ${nomesLayout[layout]}… ${Math.round(progresso * 100)}%`;
        },signal);
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const nome = `${dados.nome} - 9x16 ${layout}.${extensao}`;
        adicionar(blob,nome);
        const link = el("a","mz-botao lv-baixar-vertical");
        link.href = url;
        link.download = nome;
        link.append(svg("i-download"),` Baixar 9:16 · ${nomesLayout[layout]}`);
        card.querySelector(".lv-verticais").append(link);
        const video = card.querySelector("video");
        video.src = url;
        card.querySelector(".lv-midia").classList.add("lv-midia-vertical");
        texto.textContent = "Pronto. Também salvo na biblioteca.";
      } catch (erro) {
        if (!signal.aborted) texto.textContent = erro?.name === "NotSupportedError" ? "Este navegador não converte vídeo. Use o Chrome ou o Edge." : (erro?.message || "Não consegui converter este clipe.");
      } finally {
        delete card.dataset.convertendo;
        barra.hidden = true;
        botao.disabled = false;
      }
    });
    return fila;
  };
  $("lv-todos-reels").onclick = () => cards.querySelectorAll(".lv-card").forEach(converter);
  const marcarPasso = passo => progresso.querySelectorAll("[data-passo]").forEach(etapa => {
    const numero = Number(etapa.dataset.passo);
    etapa.dataset.estado = numero < passo ? "feito" : numero === passo ? "ativo" : "";
  });

  const mostrarMomento = (item, blob, link, duracao) => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    const nota = Number.isFinite(item.nota) ? item.nota : 0;
    const card = el("article","lv-card");
    card.dataset.nota = nota;
    const midia = el("div","lv-midia");
    const video = document.createElement("video");
    Object.assign(video,{src:url,preload:"metadata",controls:true,playsInline:true});
    const selo = el("span","lv-nota");
    selo.append(svg("i-zap"),String(nota));
    midia.append(video,selo,el("span","lv-hora",`aos ${tempoTexto(item.inicio || 0)}`));
    const corpo = el("div","lv-corpo");
    const acoes = el("div","lv-acoes");
    const baixar = el("a","mz-botao");
    baixar.href = url;
    baixar.download = `${limparNome(item.titulo)}.mp4`;
    baixar.append(svg("i-download")," Baixar");
    acoes.append(baixar);
    try {
      const origem = new URL(link);
      origem.searchParams.set("t",`${Math.floor(item.inicio || 0)}s`);
      const ver = el("a","lv-secundario");
      ver.href = origem.href;
      ver.target = "_blank";
      ver.rel = "noopener noreferrer";
      ver.append("Ver na live ",svg("i-external"));
      acoes.append(ver);
    } catch { /* The link was validated by the server; without it the card simply has no shortcut. */ }
    corpo.append(el("h4",undefined,item.titulo.replace(/\s*\([^)]*\)$/,"")),acoes);
    if (verticais) {
      card.lvDados = {blob,nome:limparNome(item.titulo)};
      const reels = el("div","lv-reels");
      const botaoReels = el("button","lv-reels-botao");
      botaoReels.type = "button";
      botaoReels.append(svg("i-phone")," Reels 9:16");
      botaoReels.onclick = () => converter(card);
      const barra = el("div","lv-barra");
      barra.hidden = true;
      barra.append(el("span"));
      reels.append(botaoReels,el("span","lv-reels-texto"),barra,el("div","lv-verticais"));
      corpo.append(reels);
    }
    card.append(midia,corpo);
    // Highest score first, like a ranking of the live's best moments.
    const depois = [...cards.children].find(outro => Number(outro.dataset.nota) < nota);
    cards.insertBefore(card,depois || null);
    if (duracao > 0 && Number.isFinite(item.inicio)) {
      const marca = el("span","lv-marca");
      const posicao = Math.min(100,Math.max(0,item.inicio / duracao * 100));
      marca.style.left = `${posicao}%`;
      // Neighbouring moments go on a second row so their score badges don't overlap.
      const vizinha = [...linha.querySelectorAll(".lv-marca:not(.lv-marca-alta)")].some(outra => Math.abs(parseFloat(outra.style.left) - posicao) < 7);
      if (vizinha) marca.classList.add("lv-marca-alta");
      marca.append(svg("i-zap"),String(nota));
      linha.append(marca);
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (ocupado) return;
    const dados = {
      tipo:"video",modo:"inteligente",url:$("link-live").value.trim(),maximo:600,
      momentos:Number(form.elements["lv-momentos"].value),segundos:Number(form.elements["lv-duracao"].value),
      direitos:$("direitos-lives").checked,
    };
    ocupado = true;
    botao.disabled = true;
    delete progresso.dataset.erro;
    progresso.hidden = false;
    resultado.hidden = true;
    cards.replaceChildren();
    linha.querySelectorAll(".lv-marca").forEach(marca => marca.remove());
    status.textContent = "";
    $("lv-progresso-titulo").textContent = "Analisando a live";
    marcarPasso(1);
    const inicio = Date.now();
    const segundos = () => Math.round((Date.now() - inicio) / 1000);
    $("lv-tempo").textContent = "0 s";
    const relogio = setInterval(() => { $("lv-tempo").textContent = `${segundos()} s`; },1000);
    progresso.scrollIntoView({behavior:"smooth",block:"nearest"});
    const recebidos = new Set();
    try {
      const {id} = await requisitar("/api/clipes-iniciar",dados,signal);
      const prazo = Date.now() + 30 * 60 * 1000;
      let lote;
      while (Date.now() < prazo) {
        signal.throwIfAborted();
        lote = await requisitar("/api/clipes-estado",{id},signal);
        if (lote.estado === "erro") throw Error(lote.erro || "Não consegui analisar essa live.");
        if (lote.passo) marcarPasso(lote.passo);
        $("lv-etapa-download").textContent = lote.passo === 4 && lote.etapa ? lote.etapa : "Só os momentos escolhidos";
        for (const item of lote.arquivos || []) {
          if (recebidos.has(item.nome)) continue;
          const resposta = await fetch(item.url,{signal,cache:"no-store"});
          if (!resposta.ok) throw Error("Não consegui receber um dos cortes. Tente de novo.");
          const blob = new Blob([await resposta.blob()],{type:"video/mp4"});
          signal.throwIfAborted();
          recebidos.add(item.nome);
          adicionar(blob,`${limparNome(item.titulo)} - ${item.nome}`);
          mostrarMomento(item,blob,dados.url,lote.duracao);
          resultado.hidden = false;
          $("lv-resumo").textContent = `${recebidos.size} momento(s) prontos até agora.`;
        }
        if (lote.estado === "pronto") break;
        await new Promise(resolve => setTimeout(resolve,2000));
      }
      if (lote?.estado !== "pronto") throw Error("A análise ainda está rodando. Tente de novo em alguns minutos.");
      progresso.hidden = true;
      $("lv-resumo").textContent = `${recebidos.size} momento(s) encontrados em ${segundos()} s, do maior para o menor. Os cortes também ficam salvos na biblioteca.`;
    } catch (erro) {
      if (!signal.aborted) {
        progresso.dataset.erro = "1";
        $("lv-progresso-titulo").textContent = "Não deu certo desta vez";
        status.textContent = erro.message;
      }
    } finally {
      clearInterval(relogio);
      ocupado = false;
      if (!signal.aborted) botao.disabled = false;
    }
  };
}
