const db = require('./db-mysql');
const { estadoFecha, fechaIso } = require('./documentos-catalogo');

const TIPOS_CONTRATO_IPS = {
  arrendamiento: 'Arrendamiento',
  obra: 'Obra',
  prestacion_servicios: 'Prestación de servicios'
};

function hoyIso() {
  const n = new Date();
  const m = String(n.getMonth() + 1).padStart(2, '0');
  const d = String(n.getDate()).padStart(2, '0');
  return `${n.getFullYear()}-${m}-${d}`;
}

async function stockDe(productoId) {
  const row = await db.queryOne(
    `SELECT COALESCE(SUM(CASE WHEN tipo = 'entrada' THEN cantidad ELSE -cantidad END), 0) AS stock
     FROM kardex_movimientos WHERE producto_id = ?`,
    [productoId]
  );
  return Number(row?.stock || 0);
}

async function eventosOperacion() {
  const items = [];
  const facturas = await db.query(
    `SELECT * FROM facturas WHERE estado = 'pendiente' ORDER BY fecha_vencimiento`
  );
  facturas.forEach((f) => {
    const fecha = fechaIso(f.fecha_vencimiento);
    const dias = Number(f.alerta_dias) || 8;
    const st = estadoFecha(fecha, dias);
    if (st !== 'vencido' && st !== 'por_vencer') return;
    items.push({
      id: `factura-${f.id}`,
      fuente: 'factura',
      tipo: 'otro',
      tipo_label: f.tipo === 'cobrar' ? 'Factura por cobrar' : 'Factura por pagar',
      titulo: `${f.tipo === 'cobrar' ? 'Cobrar' : 'Pagar'} ${f.numero ? f.numero + ' · ' : ''}${f.tercero}`,
      detalle: f.concepto,
      fecha,
      periodicidad: 'ninguna',
      alerta_dias: dias,
      fecha_estado: st,
      editable: false
    });
  });

  const contratos = await db.query(
    `SELECT * FROM contratos_ips WHERE activo = 1 ORDER BY fecha_terminacion`
  );
  contratos.forEach((c) => {
    const fecha = fechaIso(c.fecha_terminacion);
    const dias = Number(c.alerta_dias) || 32;
    const st = estadoFecha(fecha, dias);
    if (st !== 'vencido' && st !== 'por_vencer') return;
    items.push({
      id: `contratoips-${c.id}`,
      fuente: 'contrato_ips',
      tipo: 'otro',
      tipo_label: TIPOS_CONTRATO_IPS[c.tipo] || c.tipo,
      titulo: `${TIPOS_CONTRATO_IPS[c.tipo] || 'Contrato'} — ${c.tercero}`,
      detalle: c.descripcion || 'Contrato de la IPS. Avisa un mes y dos días antes.',
      fecha,
      periodicidad: 'ninguna',
      alerta_dias: dias,
      fecha_estado: st,
      editable: false
    });
  });

  const productos = await db.query(
    `SELECT p.id, p.nombre, p.stock_minimo,
            COALESCE(SUM(CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END), 0) AS stock
     FROM kardex_productos p
     LEFT JOIN kardex_movimientos m ON m.producto_id = p.id
     WHERE p.activo = 1
     GROUP BY p.id, p.nombre, p.stock_minimo`
  );
  const hoy = hoyIso();
  productos.forEach((p) => {
    if (Number(p.stock) >= Number(p.stock_minimo)) return;
    items.push({
      id: `kardex-stock-${p.id}`,
      fuente: 'kardex',
      tipo: 'insumo',
      tipo_label: 'Stock mínimo',
      titulo: `Stock bajo — ${p.nombre}`,
      detalle: `Hay ${Number(p.stock)} y el mínimo es ${Number(p.stock_minimo)}.`,
      fecha: hoy,
      periodicidad: 'ninguna',
      alerta_dias: 0,
      fecha_estado: 'vencido',
      editable: false
    });
  });

  const lotes = await db.query(
    `SELECT l.id, l.fecha_vencimiento, l.lote, p.nombre
     FROM kardex_lotes l
     INNER JOIN kardex_productos p ON p.id = l.producto_id
     WHERE p.activo = 1 AND l.fecha_vencimiento IS NOT NULL`
  );
  lotes.forEach((l) => {
    const fecha = fechaIso(l.fecha_vencimiento);
    const st = estadoFecha(fecha, 30);
    if (st !== 'vencido' && st !== 'por_vencer') return;
    items.push({
      id: `kardex-lote-${l.id}`,
      fuente: 'kardex',
      tipo: 'insumo',
      tipo_label: 'Vencimiento de lote',
      titulo: `Vence ${pLote(l)} — ${l.nombre}`,
      detalle: l.lote ? `Lote ${l.lote}` : 'Lote del kardex',
      fecha,
      periodicidad: 'ninguna',
      alerta_dias: 30,
      fecha_estado: st,
      editable: false
    });
  });

  return items;
}

function pLote(l) {
  return l.lote ? `lote ${l.lote}` : 'un lote';
}

module.exports = { TIPOS_CONTRATO_IPS, stockDe, eventosOperacion };
