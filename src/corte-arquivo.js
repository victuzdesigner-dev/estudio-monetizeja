export async function cortarArquivo(arquivo, segundos, maximo, signal, adicionar) {
  const video = document.createElement("video");
  video.playsInline = true;
  const url = URL.createObjectURL(arquivo);
  try {
    await esperar(video,"loadeddata",signal,() => { video.src = url; });
    if (!Number.isFinite(video.duration) || video.duration > maximo) throw Error(`Use um vídeo gravado de até ${maximo} segundos.`);
    if (!segundos) {
      adicionar(arquivo,arquivo.name);
      return 1;
    }
    const tipos = ["video/mp4;codecs=avc1.420034,mp4a.40.2","video/webm;codecs=vp8,opus"];
    const tipo = typeof MediaRecorder !== "undefined" && tipos.find(t => MediaRecorder.isTypeSupported(t));
    if (!tipo || !video.captureStream) throw Error("Abra o Estúdio no Chrome ou Edge para processar um arquivo.");
    const nome = arquivo.name.replace(/\.[^.]+$/,"");
    const extensao = tipo.startsWith("video/mp4") ? "mp4" : "webm";
    let parte = 0;
    for (let inicio = 0; inicio < video.duration; inicio += segundos) {
      signal.throwIfAborted();
      if (inicio) await esperar(video,"seeked",signal,() => { video.currentTime = inicio; });
      const ate = Math.min(video.duration,inicio+segundos);
      const limite = AbortSignal.any([signal,AbortSignal.timeout((segundos+15)*1000)]);
      const blob = await gravar(video,tipo,ate,limite);
      limite.throwIfAborted();
      if (!blob.size || video.error) throw Error("O navegador não concluiu o corte.");
      adicionar(blob,`${nome}-${++parte}.${extensao}`);
    }
    return parte;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

function esperar(video, evento, signal, executar) {
  const eventos = new AbortController();
  const prazo = AbortSignal.any([signal,eventos.signal,AbortSignal.timeout(10000)]);
  return new Promise((resolve,reject) => {
    prazo.throwIfAborted();
    prazo.addEventListener("abort",() => reject(prazo.reason),{once:true});
    video.addEventListener("error",() => reject(Error("Não consegui abrir o vídeo.")),{once:true,signal:prazo});
    video.addEventListener(evento,resolve,{once:true,signal:prazo});
    executar();
  }).finally(() => eventos.abort());
}

async function gravar(video, tipo, ate, signal) {
  const stream = video.captureStream();
  try {
    if (!stream.getVideoTracks().length) throw Error("Faixa de vídeo indisponível.");
    const recorder = new MediaRecorder(stream, { mimeType: tipo });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const gravacao = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: tipo }));
      recorder.onerror = () => reject(new Error("Falha ao exportar o corte."));
    });
    const parar = () => { if (recorder.state !== "inactive") recorder.stop(); };
    const verificarTempo = () => { if (video.currentTime >= ate) parar(); };
    const eventos = new AbortController();
    video.addEventListener("ended", parar, { signal: eventos.signal });
    video.addEventListener("error", parar, { signal: eventos.signal });
    signal.addEventListener("abort", parar, { once: true });
    try {
      signal.throwIfAborted();
      await video.play();
      signal.throwIfAborted();
      recorder.start();
      const monitor = setInterval(verificarTempo, 20);
      try { return await gravacao; }
      finally { clearInterval(monitor); }
    } finally {
      parar();
      eventos.abort();
      signal.removeEventListener("abort", parar);
      video.pause();
    }
  } finally {
    stream.getTracks().forEach(track => track.stop());
  }
}

