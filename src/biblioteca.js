const $ = id => document.getElementById(id);

async function extrairQuadro(url, signal) {
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  const prazo = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  function esperar(evento) {
    return new Promise((resolve, reject) => {
      prazo.throwIfAborted();
      const etapa = new AbortController();
      const opcoes = {once:true, signal:AbortSignal.any([prazo, etapa.signal])};
      prazo.addEventListener("abort", () => reject(prazo.reason), {once:true, signal:etapa.signal});
      video.addEventListener(evento, () => { etapa.abort(); resolve(); }, opcoes);
      video.addEventListener("error", () => { etapa.abort(); reject(video.error); }, opcoes);
    });
  }
  try {
    const carregado = esperar("loadeddata");
    video.src = url;
    await carregado;
    const duracao = video.duration;
    if (Number.isFinite(duracao) && duracao > 0.2) {
      const quadro = esperar("seeked");
      video.currentTime = Math.min(1, duracao * 0.25);
      await quadro;
    }
    if (!video.videoWidth || !video.videoHeight) return null;
    const tela = document.createElement("canvas");
    const escala = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
    tela.width = Math.max(1, Math.round(video.videoWidth * escala));
    tela.height = Math.max(1, Math.round(video.videoHeight * escala));
    tela.getContext("2d").drawImage(video, 0, 0, tela.width, tela.height);
    const capa = await new Promise(resolve => tela.toBlob(resolve, "image/webp", 0.78));
    return {capa, duracao};
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

function abrirBanco() {
  return new Promise((resolve,reject) => {
    const pedido = indexedDB.open("monetizeja-clipes",1);
    pedido.onupgradeneeded = () => {
      const clipes = pedido.result.createObjectStore("clipes",{keyPath:"id"});
      clipes.createIndex("conta","conta");
    };
    pedido.onsuccess = () => resolve(pedido.result);
    pedido.onerror = () => reject(pedido.error);
  });
}

export function abrirBiblioteca(conta, signal) {
  const lista = $("lista-cortes");
  const vazio = $("biblioteca-vazia");
  const filtro = $("filtrar-clipes");
  const previa = $("previa-clipe");
  const painel = $("painel-previa-clipe");
  const total = $("total-clipes");
  const itens = new Map();
  const banco = abrirBanco();
  let filaCapas = Promise.resolve();
  const observar = new IntersectionObserver(entradas => {
    for (const {target, isIntersecting} of entradas) {
      if (!isIntersecting) continue;
      observar.unobserve(target);
      const clipe = itens.get(target.dataset.clipe);
      filaCapas = filaCapas.then(async () => {
        if (signal.aborted) return;
        const quadro = await extrairQuadro(clipe.url, signal);
        if (!quadro || signal.aborted) return;
        if (quadro.capa) {
          clipe.capa = URL.createObjectURL(quadro.capa);
          clipe.imagem.src = clipe.capa;
          clipe.imagem.hidden = false;
        }
        if (Number.isFinite(quadro.duracao)) {
          const segundos = Math.round(quadro.duracao);
          clipe.tempo.textContent = `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, "0")}`;
          clipe.tempo.hidden = false;
        }
      }).catch(() => {});
    }
  }, {rootMargin:"220px"});
  const limparPrevia = () => {
    previa.pause();
    previa.removeAttribute("src");
    previa.load();
  };
  painel.onclose = () => { if (!painel.open) limparPrevia(); };
  filtro.value = "todos";
  const aviso = texto => { $("status-corte").textContent = texto; };
  const salvar = async registro => {
    const data = await banco;
    return new Promise((resolve,reject) => {
      const transacao = data.transaction("clipes","readwrite");
      transacao.objectStore("clipes").put(registro);
      transacao.oncomplete = resolve;
      transacao.onabort = transacao.onerror = () => reject(transacao.error);
    });
  };
  const filtrar = () => {
    for (const {item,registro} of itens.values()) {
      item.hidden = filtro.value !== "todos" && registro.publicado !== (filtro.value === "publicados");
    }
    const visiveis = Array.from(itens.values()).filter(({item}) => !item.hidden).length;
    total.textContent = `${visiveis} ${visiveis === 1 ? "clipe" : "clipes"}`;
    vazio.hidden = visiveis > 0;
    vazio.textContent = itens.size ? "Nenhum clipe neste filtro." : "Seus clipes aparecem aqui depois do primeiro lote.";
  };
  filtro.onchange = filtrar;
  function exibir(registro) {
    if (signal.aborted || itens.has(registro.id)) return;
    const url = URL.createObjectURL(registro.blob);
    const item = document.createElement("li");
    const titulo = document.createElement("strong");
    const ver = document.createElement("button");
    const imagem = document.createElement("img");
    const play = document.createElement("span");
    const tempo = document.createElement("span");
    const link = document.createElement("a");
    const label = document.createElement("label");
    const check = document.createElement("input");
    const acoes = document.createElement("div");
    const detalhes = document.createElement("div");
    item.dataset.clipe = registro.id;
    titulo.className = "clipe-titulo";
    titulo.textContent = registro.nome;
    titulo.title = registro.nome;
    ver.type = "button";
    ver.className = "clipe-capa";
    ver.setAttribute("aria-label", `Ver prévia de ${registro.nome}`);
    imagem.alt = "";
    imagem.decoding = "async";
    imagem.hidden = true;
    play.className = "clipe-play";
    play.textContent = "▶";
    play.setAttribute("aria-hidden", "true");
    tempo.hidden = true;
    tempo.className = "clipe-tempo";
    ver.append(imagem, play, tempo);
    ver.onclick = () => {
      $("titulo-previa-clipe").textContent = registro.nome;
      $("baixar-previa-clipe").href = url;
      $("baixar-previa-clipe").download = registro.nome;
      previa.src = url;
      painel.showModal();
      previa.play().catch(() => {});
    };
    link.href = url;
    link.download = registro.nome;
    link.textContent = "Baixar vídeo";
    link.className = "clipe-download";
    check.type = "checkbox";
    check.checked = registro.publicado;
    check.onchange = async () => {
      registro.publicado = check.checked;
      filtrar();
      try { await salvar(registro); }
      catch { if (!signal.aborted) aviso("A marca de publicação fica disponível apenas nesta sessão."); }
    };
    label.append(check, " Publicado");
    acoes.className = "clipe-acoes";
    acoes.append(link,label);
    detalhes.className = "clipe-detalhes";
    detalhes.append(titulo,acoes);
    item.append(ver,detalhes);
    itens.set(registro.id,{item,registro,url,imagem,tempo});
    lista.prepend(item);
    observar.observe(item);
    filtrar();
  }
  banco.then(data => {
    if (signal.aborted) return;
    const pedido = data.transaction("clipes").objectStore("clipes").index("conta").getAll(conta);
    pedido.onsuccess = () => pedido.result.sort((a,b) => a.criado-b.criado).forEach(exibir);
  }).catch(() => {});
  signal.addEventListener("abort",() => {
    observar.disconnect();
    if (painel.open) painel.close();
    limparPrevia();
    vazio.hidden = true;
    itens.forEach(({url,capa}) => {
      URL.revokeObjectURL(url);
      if (capa) URL.revokeObjectURL(capa);
    });
    lista.replaceChildren();
    banco.then(data => data.close()).catch(() => {});
  },{once:true});
  filtrar();
  return (blob,nome) => {
    const registro = {id:crypto.randomUUID(),conta,blob,nome,publicado:false,criado:Date.now()};
    exibir(registro);
    salvar(registro).catch(() => {
      if (!signal.aborted) aviso("O armazenamento do navegador está indisponível. Baixe o vídeo antes de sair.");
    });
  };
}
