const $ = id => document.getElementById(id);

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
  const itens = new Map();
  const banco = abrirBanco();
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
    vazio.hidden = Array.from(itens.values()).some(({item}) => !item.hidden);
    vazio.textContent = itens.size ? "Nenhum clipe neste filtro." : "Seus clipes aparecem aqui depois do primeiro lote.";
    const atual = itens.get(previa.dataset.clipe);
    if (atual?.item.hidden) {
      previa.pause();
      previa.hidden = true;
    }
  };
  filtro.onchange = filtrar;
  function exibir(registro) {
    if (signal.aborted || itens.has(registro.id)) return;
    const url = URL.createObjectURL(registro.blob);
    const item = document.createElement("li");
    const titulo = document.createElement("strong");
    const ver = document.createElement("button");
    const link = document.createElement("a");
    const label = document.createElement("label");
    const check = document.createElement("input");
    const acoes = document.createElement("div");
    titulo.textContent = registro.nome;
    ver.type = "button";
    ver.textContent = "Ver prévia";
    ver.onclick = () => {
      previa.dataset.clipe = registro.id;
      previa.src = url;
      previa.hidden = false;
      previa.focus();
    };
    link.href = url;
    link.download = registro.nome;
    link.textContent = "Baixar vídeo";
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
    acoes.append(ver,link,label);
    item.append(titulo,acoes);
    itens.set(registro.id,{item,registro,url});
    lista.prepend(item);
    filtrar();
  }
  banco.then(data => {
    if (signal.aborted) return;
    const pedido = data.transaction("clipes").objectStore("clipes").index("conta").getAll(conta);
    pedido.onsuccess = () => pedido.result.sort((a,b) => a.criado-b.criado).forEach(exibir);
  }).catch(() => {});
  signal.addEventListener("abort",() => {
    previa.pause();
    previa.removeAttribute("src");
    previa.load();
    previa.hidden = vazio.hidden = true;
    itens.forEach(({url}) => URL.revokeObjectURL(url));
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
