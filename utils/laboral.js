const SMMLV_REF = 1750905;
const AUXILIO_REF = 249095;

function diasEntre(inicio, fin) {
  const a = new Date(`${inicio}T00:00:00`);
  const b = new Date(`${fin}T00:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
}

function basePrestacional(salario, smmlv, auxilio) {
  const tope = Number(smmlv) * 2;
  const aux = Number(salario) <= tope ? Number(auxilio) : 0;
  return { auxilio: aux, base: Number(salario) + aux, derechoAuxilio: aux > 0 };
}

function liquidar({ salario, inicio, corte, smmlv = SMMLV_REF, auxilio = AUXILIO_REF }) {
  const sal = Number(salario);
  const { auxilio: aux, base, derechoAuxilio } = basePrestacional(sal, smmlv, auxilio);
  const dias = diasEntre(inicio, corte);
  const cesantias = base * dias / 360;
  const intereses = cesantias * dias * 0.12 / 360;
  const prima = base * dias / 360;
  const dotacion = sal > 0 && sal <= Number(smmlv) * 2;
  return {
    salario: sal,
    smmlv: Number(smmlv),
    auxilio: aux,
    derechoAuxilio,
    base,
    dias,
    cesantias,
    intereses,
    prima,
    dotacion,
    entregasDotacion: dotacion ? ['30 de abril', '31 de agosto', '20 de diciembre'] : []
  };
}

function proyectarEscala(valorMensual) {
  const mes = Number(valorMensual) || 0;
  return { mensual: mes, semestral: mes * 6, anual: mes * 12 };
}

function proyectarUnidades(valorUnidad, unidadesMes) {
  const mensual = (Number(valorUnidad) || 0) * (Number(unidadesMes) || 0);
  return { mensual, semestral: mensual * 6, anual: mensual * 12 };
}

module.exports = {
  SMMLV_REF,
  AUXILIO_REF,
  liquidar,
  proyectarEscala,
  proyectarUnidades
};
