(() => {
  const origem = "https://estudio-monetizeja.netlify.app";
  const ativo = new Map();
  window.addEventListener("message", event => {
    const msg = event.data;
    if (event.source !== window || event.origin !== origem || msg?.canal !== "monetizeja-portal" ||
        !/^[a-f0-9-]{36}$/.test(msg.id || "")) return;
    if (msg.tipo === "cancelar") { ativo.get(msg.id)?.disconnect(); return; }
    if (!["verificar", "gerar"].includes(msg.tipo) || ativo.has(msg.id)) return;
    const porta = chrome.runtime.connect({name:"monetizeja-flow"});
    ativo.set(msg.id,porta);
    const enviar = dados => window.postMessage({...dados, canal:"monetizeja-flow", id:msg.id},origem);
    porta.onMessage.addListener(enviar);
    porta.onDisconnect.addListener(() => {
      ativo.delete(msg.id);
      enviar({tipo:"desconectado"});
    });
    porta.postMessage({tipo:msg.tipo,cenas:msg.cenas});
  });
})();
