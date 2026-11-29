import { configurarCriacao, configurarDescoberta } from "./criacao.js";
import { configurarMontagem } from "./montagem.js";
import { configurarPrompts } from "./video-prompts.js";

const $ = id => document.getElementById(id);
const estudio = $("estudio-web");
const previa = $("previa-corte");
const inicio = $("inicio-corte");
const fim = $("fim-corte");
const arquivo = $("arquivo-corte");
const status = $("status-corte");
const lista = $("lista-cortes");
const modo = $("modo-corte");
const duracao = $("duracao-corte");
const resultados = [];
let fonte;
let tarefa;

function limparResultados() {
  resultados.splice(0).forEach(url => URL.revokeObjectURL(url));
  lista.replaceChildren();
  $("cortes-resultados").hidden = true;
}

function adicionarResultado(blob, nome) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  const label = document.createElement("label");
  const check = document.createElement("input");
  check.type = "checkbox";
  label.append(check, " Publicado");
  const url = URL.createObjectURL(blob);
  resultados.push(url);
  link.href = url;
  link.download = nome;
  link.textContent = `Baixar ${nome}`;
  item.append(link, label);
  lista.append(item);
  $("cortes-resultados").hidden = false;
}

async function gravar(video, tipo, ate, signal, texto) {
  const stream = video.captureStream();
  let tela;
  let quadro;
  try {
    if (!stream.getVideoTracks().length) throw new Error("Este arquivo não contém uma faixa de vídeo disponível.");
    if (texto) {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      const comeco = video.currentTime;
      const desenhar = () => {
        ctx.drawImage(video, 0, 0);
        if (video.currentTime - comeco < 3) {
          const fonte = Math.max(14, Math.round(canvas.width * .055));
          ctx.font = `bold ${fonte}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "rgba(0,0,0,.65)";
          ctx.fillRect(0, canvas.height * .12 - fonte, canvas.width, 2 * fonte);
          ctx.fillStyle = "white";
          ctx.fillText(texto, canvas.width / 2, canvas.height * .12, canvas.width * .94);
        }
        quadro = video.requestVideoFrameCallback(desenhar);
      };
      desenhar();
      tela = canvas.captureStream(30);
    }
    const midia = tela ? new MediaStream([...tela.getVideoTracks(), ...stream.getAudioTracks()]) : stream;
    const recorder = new MediaRecorder(midia, { mimeType: tipo });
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
    if (quadro !== undefined) video.cancelVideoFrameCallback(quadro);
    tela?.getTracks().forEach(track => track.stop());
    stream.getTracks().forEach(track => track.stop());
  }
}

export function abrirEstudio(voltar, verificarAcesso, requisitar) {
  const sessao = new AbortController();
  const corte = $("form-corte");
  const criacao = $("form-criacao");
  const descobrir = $("form-descobrir");
  const abas = [["aba-cortes", corte], ["aba-criacao", criacao], ["aba-prompts", $("form-prompts")], ["aba-descobrir", descobrir], ["aba-montagem", $("form-montagem")]];
  for (const [id, form] of abas) {
    form.hidden = form !== corte;
    $(id).setAttribute("aria-pressed", String(form === corte));
    $(id).onclick = () => {
      if (tarefa) return;
      for (const [aba, painel] of abas) {
        painel.hidden = painel !== form;
        $(aba).setAttribute("aria-pressed", String(painel === form));
      }
    };
  }
  const importarVideos = configurarMontagem(verificarAcesso, sessao.signal);
  const receberVideos = arquivos => {
    $("aba-montagem").click();
    importarVideos(arquivos);
  };
  configurarCriacao(requisitar, sessao.signal, receberVideos);
  configurarPrompts(requisitar, sessao.signal, receberVideos);
  configurarDescoberta(requisitar, sessao.signal);
  const atualizarModo = () => {
    inicio.closest(".intervalo-corte").hidden = modo.value !== "trecho";
    $("campo-duracao").hidden = modo.value !== "lote";
    $("campo-maximo").hidden = modo.value === "trecho";
    $("campo-texto-corte").hidden = modo.value === "inteiro";
    inicio.disabled = fim.disabled = modo.value !== "trecho";
    $("gerar-corte").textContent = {trecho:"Gerar corte", lote:"Gerar cortes", inteiro:"Preparar vídeo inteiro"}[modo.value];
  };
  modo.onchange = atualizarModo;
  atualizarModo();
  $("fechar-estudio").onclick = () => estudio.close();
  estudio.onclose = () => {
    sessao.abort();
    tarefa?.abort();
    previa.pause();
    previa.removeAttribute("src");
    previa.load();
    previa.hidden = true;
    $("previa-vazia").hidden = false;
    $("quantidade-videos").hidden = true;
    if (fonte) URL.revokeObjectURL(fonte);
    fonte = undefined;
    limparResultados();
    corte.reset();
    criacao.reset();
    descobrir.reset();
    $("resultado-criacao").hidden = true;
    $("gerar-roteiro").disabled = false;
    $("status-criacao").textContent = "";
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
    status.textContent = "";
    fonte = undefined;
    const total = arquivo.files.length;
    $("previa-vazia").hidden = total > 0;
    $("quantidade-videos").hidden = total === 0;
    $("quantidade-videos").textContent = total === 1 ? "1 arquivo" : `${total} arquivos`;
    if (!arquivo.files.length) {
      previa.removeAttribute("src");
      previa.load();
      previa.hidden = true;
      return;
    }
    fonte = URL.createObjectURL(arquivo.files[0]);
    previa.src = fonte;
    previa.hidden = false;
  };
  corte.onsubmit = async event => {
    event.preventDefault();
    if (tarefa) return;
    const arquivos = Array.from(arquivo.files);
    const inteiro = modo.value === "inteiro";
    const lote = modo.value === "lote";
    const texto = $("texto-corte").value.trim();
    const inicioManual = inicio.valueAsNumber;
    const fimManual = fim.valueAsNumber;
    const maximo = $("maximo-original").valueAsNumber;
    const duracaoLote = duracao.valueAsNumber;
    if (!arquivos.length) return;
    if (arquivos.length > 15 || (!lote && !inteiro && arquivos.length > 1)) {
      status.textContent = "Selecione um arquivo para um trecho ou até 15 no lote.";
      return;
    }
    if ((!inteiro && !lote && !(inicioManual >= 0 && fimManual > inicioManual && fimManual <= previa.duration))
      || (lote && !(duracaoLote >= 1))) {
      status.textContent = "Confira a duração do corte.";
      return;
    }
    const tipo = typeof MediaRecorder !== "undefined" &&
      ["video/mp4;codecs=avc1.420034,mp4a.40.2", "video/webm;codecs=vp8,opus"].find(t => MediaRecorder.isTypeSupported(t));
    if (!inteiro && (!tipo || !previa.captureStream || (texto && !previa.requestVideoFrameCallback))) {
      status.textContent = "Abra o Estúdio em uma versão atual do Chrome ou Edge para exportar o corte.";
      return;
    }
    const trabalho = new AbortController();
    tarefa = trabalho;
    modo.disabled = arquivo.disabled = $("gerar-corte").disabled = true;
    previa.controls = false;
    try {
      if (!await verificarAcesso()) throw new Error("Não foi possível confirmar o acesso da sua conta.");
      trabalho.signal.throwIfAborted();
      let prontos = 0;
      let pulados = 0;
      for (const arquivoAtual of arquivos) {
        if (lote || (inteiro && Number.isFinite(maximo))) {
          await new Promise((resolve, reject) => {
            const eventos = new AbortController();
            const signal = AbortSignal.any([trabalho.signal, eventos.signal, AbortSignal.timeout(10000)]);
            signal.throwIfAborted();
            signal.addEventListener("abort", () => reject(signal.reason), {once:true});
            previa.addEventListener("loadeddata", () => { resolve(); eventos.abort(); }, {once:true,signal});
            previa.addEventListener("error", () => { reject(new Error("Arquivo de vídeo inválido.")); eventos.abort(); }, {once:true,signal});
            if (fonte) URL.revokeObjectURL(fonte);
            fonte = URL.createObjectURL(arquivoAtual);
            previa.src = fonte;
          });
          if (!Number.isFinite(previa.duration) || (Number.isFinite(maximo) && previa.duration > maximo)) { pulados++; continue; }
        }
        if (inteiro) { adicionarResultado(arquivoAtual, arquivoAtual.name); prontos++; continue; }
        previa.pause();
        const de = lote ? 0 : inicioManual;
        const ate = lote ? previa.duration : fimManual;
        const passo = lote ? duracaoLote : ate - de;
        const partes = Math.ceil((ate - de) / passo);
        if (partes > 24 || partes + prontos > 60) { pulados++; continue; }
        const extensao = tipo.startsWith("video/mp4") ? "mp4" : "webm";
        const nome = arquivoAtual.name.replace(/\.[^.]+$/, "");
        for (let parte = 0; parte < partes; parte++) {
          trabalho.signal.throwIfAborted();
          const comeco = de + parte * passo;
          const termino = Math.min(ate, comeco + passo);
          if (Math.abs(previa.currentTime - comeco) > 0.001) {
            await new Promise((resolve, reject) => {
              const signal = AbortSignal.any([trabalho.signal, AbortSignal.timeout(10000)]);
              signal.addEventListener("abort", () => reject(signal.reason), { once:true });
              previa.addEventListener("seeked", resolve, { once:true, signal });
              previa.currentTime = comeco;
            });
          }
          status.textContent = `Gerando ${parte + 1} de ${partes}. Mantenha esta aba aberta.`;
          const limite = AbortSignal.timeout(Math.min(2147483647, Math.ceil((termino - comeco + 15) * 1000)));
          const sinal = AbortSignal.any([trabalho.signal, limite]);
          const blob = await gravar(previa, tipo, termino, sinal, texto);
          sinal.throwIfAborted();
          if (!blob.size || previa.error) throw new Error("O navegador não concluiu o corte. Tente outro arquivo.");
          prontos++;
          adicionarResultado(blob, `${nome}-corte-${parte + 1}.${extensao}`);
        }
      }
      status.textContent = `${prontos} arquivo(s) pronto(s) para baixar.${pulados ? ` ${pulados} original(is) fora dos limites.` : ""}`;
    } catch (error) {
      if (!trabalho.signal.aborted) status.textContent = error.name === "TimeoutError" ? "A exportação demorou demais. Tente um trecho menor." : error.message;
    } finally {
      tarefa = undefined;
      modo.disabled = arquivo.disabled = $("gerar-corte").disabled = false;
      previa.controls = true;
    }
  };
  estudio.showModal();
}
