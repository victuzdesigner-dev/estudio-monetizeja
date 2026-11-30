export const planos = Object.freeze({
  mensal: Object.freeze({ nome: "Mensal", centavos: 500, dias: 30 }),
  vitalicio: Object.freeze({ nome: "Vitalício", centavos: 1500, dias: null }),
});

export function planoPorCodigo(codigo) {
  return typeof codigo === "string" && Object.hasOwn(planos, codigo) ? planos[codigo] : null;
}
