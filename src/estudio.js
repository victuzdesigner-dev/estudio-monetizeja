const $ = id => document.getElementById(id);
const estudio = $("estudio-web");
const previa = $("previa-corte");
const inicio = $("inicio-corte");
const fim = $("fim-corte");
const arquivo = $("arquivo-corte");
const baixar = $("baixar-corte");
const status = $("status-corte");
let fonte;
let resultado;
let tarefa;

function limparResultado() {
  if (resultado) URL.revokeObjectURL(resultado);
  resultado = undefined;
  baixar.hidden = true;
  baixar.removeAttribute("href");
}

async function gravar(video, tipo, ate, signal) {
  const stream = video.captureStream();
  try {
    if (!stream.getVideoTracks().length) throw new Error("Este arquivo não contém uma faixa de vídeo disponível.");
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

export function abrirEstudio(voltar, verificarAcesso) {
  $("fechar-estudio").onclick = () => estudio.close();
  estudio.onclose = () => {
    tarefa?.abort();
    previa.pause();
    previa.removeAttribute("src");
    previa.load();
    previa.hidden = true;
    if (fonte) URL.revokeObjectURL(fonte);
    fonte = undefined;
    limparResultado();
    $("form-corte").reset();
    status.textContent = "";
    voltar();
  };
  previa.onloadedmetadata = () => {
    inicio.max = previa.duration;
    fim.max = previa.duration;
    fim.value = previa.duration;
  };
  previa.onerror = () => { if (fonte) status.textContent = "Não consegui abrir este vídeo. Tente um MP4."; };
  arquivo.onchange = () => {
    if (fonte) URL.revokeObjectURL(fonte);
    limparResultado();
    status.textContent = "";
    if (!arquivo.files.length) return;
    fonte = URL.createObjectURL(arquivo.files[0]);
    previa.src = fonte;
    previa.hidden = false;
  };
  $("form-corte").onsubmit = async event => {
    event.preventDefault();
    if (tarefa) return;
    limparResultado();
    const de = inicio.valueAsNumber;
    const ate = fim.valueAsNumber;
    if (!(de >= 0 && ate > de && ate <= previa.duration)) {
      status.textContent = "Informe um intervalo dentro da duração do vídeo.";
      return;
    }
    const tipo = typeof MediaRecorder !== "undefined" &&
      ["video/mp4;codecs=avc1.420034,mp4a.40.2", "video/webm;codecs=vp8,opus"].find(t => MediaRecorder.isTypeSupported(t));
    if (!tipo || !previa.captureStream) {
      status.textContent = "Abra o Estúdio em uma versão atual do Chrome ou Edge para exportar o corte.";
      return;
    }
    const trabalho = new AbortController();
    tarefa = trabalho;
    arquivo.disabled = $("gerar-corte").disabled = true;
    previa.controls = false;
    try {
      if (!await verificarAcesso()) throw new Error("Não foi possível confirmar o acesso da sua conta.");
      trabalho.signal.throwIfAborted();
      previa.pause();
      if (previa.currentTime !== de) {
        await new Promise((resolve, reject) => {
          const signal = AbortSignal.any([trabalho.signal, AbortSignal.timeout(10000)]);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          previa.addEventListener("seeked", resolve, { once: true, signal });
          previa.currentTime = de;
        });
      }
      status.textContent = "Gerando o trecho em tempo real. Mantenha esta aba aberta.";
      const limite = AbortSignal.timeout(Math.ceil((ate - de + 15) * 1000));
      const sinal = AbortSignal.any([trabalho.signal, limite]);
      const blob = await gravar(previa, tipo, ate, sinal);
      sinal.throwIfAborted();
      if (!blob.size || previa.error) throw new Error("O navegador não concluiu o corte. Tente outro arquivo.");
      const extensao = tipo.startsWith("video/mp4") ? "mp4" : "webm";
      resultado = URL.createObjectURL(blob);
      baixar.href = resultado;
      baixar.download = `corte.${extensao}`;
      baixar.textContent = `Baixar ${extensao.toUpperCase()}`;
      baixar.hidden = false;
      status.textContent = "Corte pronto para baixar.";
    } catch (error) {
      if (!trabalho.signal.aborted) status.textContent = error.name === "TimeoutError" ? "A exportação demorou demais. Tente um trecho menor." : error.message;
    } finally {
      tarefa = undefined;
      arquivo.disabled = $("gerar-corte").disabled = false;
      previa.controls = true;
    }
  };
  estudio.showModal();
}
