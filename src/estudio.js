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

export function abrirEstudio(voltar, verificarAcesso, gerarRoteiro) {
  const sessao = new AbortController();
  const corte = $("form-corte");
  const criacao = $("form-criacao");
  const descobrir = $("form-descobrir");
  const abas = [["aba-cortes", corte], ["aba-criacao", criacao], ["aba-descobrir", descobrir]];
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
  descobrir.onsubmit = event => {
    event.preventDefault();
    const nicho = $("nicho-estudio").value.trim();
    if (!nicho) return;
    const redes = {facebook:"https://www.facebook.com/search/videos/?q=", tiktok:"https://www.tiktok.com/search?q=", youtube:"https://www.youtube.com/results?search_query="};
    const destino = redes[$("rede-estudio").value];
    if (destino) window.open(destino + encodeURIComponent(nicho), "_blank", "noopener,noreferrer");
  };
  criacao.onsubmit = async event => {
    event.preventDefault();
    const chave = $("chave-gemini");
    const botao = $("gerar-roteiro");
    botao.disabled = true;
    $("status-criacao").textContent = "Gerando roteiro com o Gemini…";
    try {
      const dados = await gerarRoteiro({ideia:$("ideia-novelinha").value, cenas:$("cenas-novelinha").valueAsNumber}, chave.value.trim(), sessao.signal);
      sessao.signal.throwIfAborted();
      $("roteiro-novelinha").value = dados.roteiro;
      $("resultado-criacao").hidden = false;
      $("status-criacao").textContent = "Roteiro pronto. Copie o prompt de cada cena para gerar no Flow.";
    } catch (error) {
      if (!sessao.signal.aborted) $("status-criacao").textContent = error.message;
    } finally { if (!sessao.signal.aborted) botao.disabled = false; }
  };
  $("copiar-roteiro").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("roteiro-novelinha").value);
      $("status-criacao").textContent = "Roteiro copiado.";
    } catch {
      $("roteiro-novelinha").select();
      $("status-criacao").textContent = "Use Ctrl+C para copiar o texto selecionado.";
    }
  };
  const atualizarModo = () => {
    inicio.closest(".intervalo-corte").hidden = modo.value !== "trecho";
    $("campo-duracao").hidden = modo.value !== "lote";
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
    const arquivoAtual = arquivo.files[0];
    if (!arquivoAtual) return;
    const inteiro = modo.value === "inteiro";
    const lote = modo.value === "lote";
    const texto = $("texto-corte").value.trim();
    const de = lote ? 0 : inicio.valueAsNumber;
    const ate = lote ? previa.duration : fim.valueAsNumber;
    const passo = lote ? duracao.valueAsNumber : ate - de;
    if (!inteiro && !(de >= 0 && ate > de && ate <= previa.duration && Number.isFinite(ate) && passo > 0)) {
      status.textContent = "Informe um intervalo dentro da duração do vídeo.";
      return;
    }
    const partes = inteiro ? 1 : Math.ceil((ate - de) / passo);
    if (partes > 24) {
      status.textContent = "Este lote geraria mais de 24 cortes. Aumente a duração por corte.";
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
      if (inteiro) {
        adicionarResultado(arquivoAtual, arquivoAtual.name);
        status.textContent = "Vídeo inteiro pronto para baixar.";
        return;
      }
      previa.pause();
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
        adicionarResultado(blob, `${nome}-corte-${parte + 1}.${extensao}`);
      }
      status.textContent = partes === 1 ? "Corte pronto para baixar." : `${partes} cortes prontos para baixar.`;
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
