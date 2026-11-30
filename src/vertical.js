// Turns a horizontal clip into a 9:16 (Reels) video inside the browser, so the free worker
// never has to re-encode. The clip plays once in real time while a canvas is recorded.
const LARGURA = 720;
const ALTURA = 1280;
const TIPOS = ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4;codecs=avc1.42E01F,mp4a.40.2", "video/mp4",
  "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus"];

export function suportaVertical() {
  return typeof MediaRecorder !== "undefined" && typeof AudioContext !== "undefined"
    && typeof HTMLCanvasElement.prototype.captureStream === "function" && TIPOS.some(t => MediaRecorder.isTypeSupported(t));
}

function esperar(video, evento, signal) {
  return new Promise((resolve, reject) => {
    const fim = new AbortController();
    video.addEventListener(evento, () => { fim.abort(); resolve(); }, {once: true, signal: fim.signal});
    video.addEventListener("error", () => { fim.abort(); reject(Error("Não consegui ler este clipe para converter.")); }, {once: true, signal: fim.signal});
    signal?.addEventListener("abort", () => { fim.abort(); reject(signal.reason); }, {once: true, signal: fim.signal});
  });
}

/**
 * Convert `blob` to 720x1280. `layout` is "desfocado" (whole frame over a blurred copy) or
 * "recorte" (center crop). Resolves with {blob, extensao}; `aoProgredir` receives 0..1.
 */
export async function converterVertical(blob, layout, aoProgredir, signal) {
  const tipo = TIPOS.find(t => MediaRecorder.isTypeSupported(t));
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.playsInline = true;
  video.preload = "auto";
  const canvas = Object.assign(document.createElement("canvas"), {width: LARGURA, height: ALTURA});
  const ctx = canvas.getContext("2d");
  // A tiny canvas scaled up is a cheap blur: no per-frame filter needed.
  const fundo = Object.assign(document.createElement("canvas"), {width: 27, height: 48});
  const fctx = fundo.getContext("2d");
  // Scaling up in two steps turns the tiny frame into a soft blur instead of visible blocks.
  const meio = Object.assign(document.createElement("canvas"), {width: 108, height: 192});
  const mctx = meio.getContext("2d");
  mctx.imageSmoothingEnabled = true;
  mctx.imageSmoothingQuality = "high";
  const audio = new AudioContext();
  let ativo = false;
  let pedido = 0;
  try {
    const carregado = esperar(video, "loadeddata", signal);
    video.src = url;
    await carregado;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) throw Error("Este clipe não tem imagem para converter.");
    const desenhar = () => {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, LARGURA, ALTURA);
      if (layout === "recorte") {
        const largo = w / h > LARGURA / ALTURA;
        const cw = largo ? h * LARGURA / ALTURA : w;
        const ch = largo ? h : w * ALTURA / LARGURA;
        ctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, LARGURA, ALTURA);
        return;
      }
      const escala = Math.max(fundo.width / w, fundo.height / h);
      fctx.drawImage(video, (fundo.width - w * escala) / 2, (fundo.height - h * escala) / 2, w * escala, h * escala);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      mctx.drawImage(fundo, 0, 0, meio.width, meio.height);
      ctx.drawImage(meio, 0, 0, LARGURA, ALTURA);
      ctx.fillStyle = "rgba(0,0,0,.38)";
      ctx.fillRect(0, 0, LARGURA, ALTURA);
      const dh = Math.min(ALTURA, LARGURA * h / w);
      ctx.drawImage(video, 0, (ALTURA - dh) / 2, LARGURA, dh);
    };
    desenhar();
    // Route the sound into the recording only, so converting doesn't play audio out loud.
    const saida = audio.createMediaStreamDestination();
    audio.createMediaElementSource(video).connect(saida);
    const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...saida.stream.getAudioTracks()]);
    const gravador = new MediaRecorder(stream, {mimeType: tipo, videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 128_000});
    const partes = [];
    gravador.ondataavailable = event => { if (event.data.size) partes.push(event.data); };
    const parado = new Promise(resolve => { gravador.onstop = resolve; });
    const progresso = () => Math.min(1, video.currentTime / (video.duration || 1));
    // A 30 fps timer draws the frames: unlike requestAnimationFrame it keeps running in a tab
    // that is open but not painted. If the browser throttles it anyway (a hidden tab runs
    // timers about once a second), recording pauses until frames flow on time again.
    let ultimo = performance.now();
    let freado = false;
    const quadro = () => {
      if (!ativo) return;
      const agora = performance.now();
      const lento = agora - ultimo > 250;
      ultimo = agora;
      if (lento && !freado && !video.paused) {
        freado = true;
        video.pause();
        if (gravador.state === "recording") gravador.pause();
      } else if (!lento && freado && !document.hidden) {
        freado = false;
        if (gravador.state === "paused") gravador.resume();
        video.play().catch(() => {});
      }
      if (!freado) desenhar();
      aoProgredir?.(progresso(), freado);
      pedido = setTimeout(quadro, 1000 / 30);
    };
    // Browsers stop painting hidden tabs, which would freeze the recorded picture. Recording
    // pauses with the tab and resumes when the person comes back.
    const visivel = () => new Promise((resolve, reject) => {
      if (!document.hidden) return resolve();
      aoProgredir?.(progresso(), true);
      const fim = new AbortController();
      document.addEventListener("visibilitychange", () => { if (!document.hidden) { fim.abort(); resolve(); } }, {signal: fim.signal});
      signal?.addEventListener("abort", () => { fim.abort(); reject(signal.reason); }, {once: true, signal: fim.signal});
    });
    const aoMudarAba = async () => {
      if (!ativo || !document.hidden) return;
      video.pause();
      if (gravador.state === "recording") gravador.pause();
      try {
        await visivel();
      } catch {
        return;
      }
      if (!ativo) return;
      if (gravador.state === "paused") gravador.resume();
      await video.play().catch(() => {});
    };
    const terminou = esperar(video, "ended", signal);
    try {
      await visivel();
      await audio.resume();
      gravador.start(1000);
      ativo = true;
      document.addEventListener("visibilitychange", aoMudarAba);
      await video.play();
      quadro();
      await terminou;
    } finally {
      ativo = false;
      document.removeEventListener("visibilitychange", aoMudarAba);
      clearTimeout(pedido);
      if (gravador.state !== "inactive") gravador.stop();
      await parado;
      stream.getTracks().forEach(track => track.stop());
    }
    signal?.throwIfAborted();
    aoProgredir?.(1);
    const mime = tipo.split(";")[0];
    return {blob: new Blob(partes, {type: mime}), extensao: mime === "video/mp4" ? "mp4" : "webm"};
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
    audio.close();
  }
}
