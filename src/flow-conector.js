const origem = "https://estudio-monetizeja.netlify.app";
const limite = 80 * 1024 * 1024;

export function gerarNoFlow(cenas, progresso, signal) {
  if (location.origin !== origem) return Promise.reject(new Error("O conector funciona no portal publicado."));
  const id = crypto.randomUUID();
  const arquivos = [];
  let arquivo;
  return new Promise((resolve,reject) => {
    signal.throwIfAborted();
    const ouvir = new AbortController();
    let prazo;
    const encerrar = (erro, resultado) => {
      clearTimeout(prazo);
      ouvir.abort();
      window.postMessage({canal:"monetizeja-portal",id,tipo:"cancelar"},origem);
      if (erro) reject(erro);
      else resolve(resultado);
    };
    const esperar = (ms, erro) => {
      clearTimeout(prazo);
      prazo = setTimeout(() => encerrar(new Error(erro)),ms);
    };
    signal.addEventListener("abort", () => encerrar(signal.reason), {once:true,signal:ouvir.signal});
    window.addEventListener("message", event => {
      const msg = event.data;
      if (event.source !== window || event.origin !== origem || msg?.canal !== "monetizeja-flow" || msg.id !== id) return;
      esperar(60000,"O conector parou de responder. Confira a aba do Flow e os clipes já gerados antes de tentar novamente.");
      try {
        switch (msg.tipo) {
          case "pulso": break;
          case "progresso": progresso(msg.texto); break;
          case "inicio-arquivo":
            if (arquivo || msg.indice !== arquivos.length || msg.indice >= cenas.length ||
                !Number.isInteger(msg.bytes) || msg.bytes < 1 || msg.bytes > limite || !["video/mp4","video/webm"].includes(msg.mime)) throw Error("O conector devolveu um arquivo inválido.");
            arquivo = {partes:[],esperado:msg.bytes,tamanho:0,mime:msg.mime};
            break;
          case "parte-arquivo": {
            if (!arquivo || msg.indice !== arquivos.length || typeof msg.dados !== "string" || msg.dados.length > 270000) throw Error("Transferência inválida.");
            const bytes = Uint8Array.from(atob(msg.dados),letra => letra.charCodeAt(0));
            arquivo.tamanho += bytes.length;
            if (arquivo.tamanho > arquivo.esperado) throw Error("Transferência maior que o tamanho informado.");
            arquivo.partes.push(bytes);
            break;
          }
          case "fim-arquivo":
            if (!arquivo || msg.indice !== arquivos.length || arquivo.tamanho !== arquivo.esperado) throw Error("O vídeo chegou incompleto.");
            arquivos.push(new File(arquivo.partes,`cena-${arquivos.length + 1}.${arquivo.mime.split('/')[1]}`,{type:arquivo.mime}));
            arquivo = undefined;
            break;
          case "concluido":
            if (arquivo || arquivos.length !== cenas.length) throw Error("Ainda faltam cenas na fila do Flow.");
            encerrar(null,arquivos);
            break;
          case "erro": throw Error(msg.texto || "O Flow interrompeu a geração.");
          case "desconectado": throw Error("O conector foi desconectado. Confira a aba do Flow.");
        }
      } catch (erro) { encerrar(erro); }
    }, {signal:ouvir.signal});
    esperar(5000,"O conector do Flow não respondeu. Instale a extensão piloto no Chrome e recarregue o portal.");
    window.postMessage({canal:"monetizeja-portal",id,tipo:"gerar",cenas},origem);
  });
}
