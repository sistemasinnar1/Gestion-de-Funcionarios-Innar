const express = require('express');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const router = express.Router();
const db = require('../utils/db-mysql');
const { requireAuth, safeError } = require('../middleware');
const { fechaIso } = require('../utils/documentos-catalogo');
const { liquidar, proyectarUnidades, SMMLV_REF, AUXILIO_REF } = require('../utils/laboral');
const { stockDe, TIPOS_CONTRATO_IPS } = require('../utils/gestion-datos');

function clean(value, max) {
  return String(value || '').trim().slice(0, max);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function puedeAprobar(req) {
  return ['superadmin', 'admin', 'calidad'].includes(req.session.rol);
}

const TIPOS_GUIA = {
  rit: 'RIT',
  funcion: 'Función de cargo',
  guia: 'Guía',
  protocolo: 'Protocolo',
  procedimiento: 'Procedimiento'
};

router.get('/gestion/kardex', requireAuth, async (_req, res) => {
  try {
    const productos = await db.query(
      `SELECT p.*,
              COALESCE(SUM(CASE WHEN m.tipo = 'entrada' THEN m.cantidad ELSE -m.cantidad END), 0) AS stock
       FROM kardex_productos p
       LEFT JOIN kardex_movimientos m ON m.producto_id = p.id
       WHERE p.activo = 1
       GROUP BY p.id, p.nombre, p.tipo, p.unidad, p.stock_minimo, p.activo, p.creado_en
       ORDER BY p.nombre`
    );
    res.json(productos.map((p) => ({ ...p, stock: Number(p.stock), stock_minimo: Number(p.stock_minimo) })));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/kardex/:id', requireAuth, async (req, res) => {
  try {
    const producto = await db.queryOne('SELECT * FROM kardex_productos WHERE id = ? AND activo = 1', [req.params.id]);
    if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
    const lotes = await db.query('SELECT * FROM kardex_lotes WHERE producto_id = ? ORDER BY id DESC', [producto.id]);
    const movimientos = await db.query(
      `SELECT m.*, l.proveedor, l.lote, l.registro_invima, l.descripcion AS lote_desc
       FROM kardex_movimientos m
       LEFT JOIN kardex_lotes l ON l.id = m.lote_id
       WHERE m.producto_id = ?
       ORDER BY m.fecha DESC, m.id DESC`,
      [producto.id]
    );
    producto.stock = await stockDe(producto.id);
    res.json({ producto, lotes, movimientos });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/kardex/productos', requireAuth, async (req, res) => {
  try {
    const nombre = clean(req.body?.nombre, 180);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre del artículo' });
    const result = await db.execute(
      `INSERT INTO kardex_productos (nombre, tipo, unidad, stock_minimo) VALUES (?, ?, ?, ?)`,
      [nombre, clean(req.body?.tipo, 40) || 'insumo', clean(req.body?.unidad, 40) || 'unidad', num(req.body?.stock_minimo) || 0]
    );
    const row = await db.queryOne('SELECT * FROM kardex_productos WHERE id = ?', [result.insertId]);
    res.status(201).json(row);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/kardex/movimientos', requireAuth, async (req, res) => {
  try {
    const productoId = parseInt(req.body?.producto_id, 10);
    const tipo = req.body?.tipo === 'salida' ? 'salida' : 'entrada';
    const cantidad = num(req.body?.cantidad);
    const fecha = fechaIso(req.body?.fecha);
    if (!productoId || !cantidad || cantidad <= 0 || !fecha) {
      return res.status(400).json({ error: 'Indica artículo, cantidad y fecha' });
    }
    const producto = await db.queryOne('SELECT id FROM kardex_productos WHERE id = ? AND activo = 1', [productoId]);
    if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
    let loteId = parseInt(req.body?.lote_id, 10) || null;
    if (tipo === 'entrada' && !loteId) {
      const lote = await db.execute(
        `INSERT INTO kardex_lotes (producto_id, proveedor, lote, registro_invima, descripcion, fecha_vencimiento)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          productoId,
          clean(req.body?.proveedor, 180) || null,
          clean(req.body?.lote, 80) || null,
          clean(req.body?.registro_invima, 80) || null,
          clean(req.body?.descripcion, 255) || null,
          fechaIso(req.body?.fecha_vencimiento)
        ]
      );
      loteId = lote.insertId;
    }
    if (tipo === 'salida') {
      const stock = await stockDe(productoId);
      if (cantidad > stock + 0.0001) {
        return res.status(400).json({ error: 'La salida es mayor que el stock disponible' });
      }
    }
    await db.execute(
      `INSERT INTO kardex_movimientos (producto_id, lote_id, tipo, cantidad, fecha, nota, creado_por)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [productoId, loteId, tipo, cantidad, fecha, clean(req.body?.nota, 255) || null, req.session.usuarioId || null]
    );
    res.status(201).json({ ok: true, stock: await stockDe(productoId) });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/kardex/:id/excel', requireAuth, async (req, res) => {
  try {
    const producto = await db.queryOne('SELECT * FROM kardex_productos WHERE id = ?', [req.params.id]);
    if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
    const movimientos = await db.query(
      `SELECT m.fecha, m.tipo, m.cantidad, m.nota, l.proveedor, l.lote, l.registro_invima
       FROM kardex_movimientos m
       LEFT JOIN kardex_lotes l ON l.id = m.lote_id
       WHERE m.producto_id = ?
       ORDER BY m.fecha, m.id`,
      [producto.id]
    );
    const lines = [['Fecha', 'Tipo', 'Cantidad', 'Proveedor', 'Lote', 'INVIMA', 'Nota']];
    let saldo = 0;
    movimientos.forEach((m) => {
      saldo += m.tipo === 'entrada' ? Number(m.cantidad) : -Number(m.cantidad);
      lines.push([
        String(m.fecha).slice(0, 10), m.tipo, String(m.cantidad),
        m.proveedor || '', m.lote || '', m.registro_invima || '', m.nota || ''
      ]);
    });
    lines.push(['Saldo', '', String(saldo), '', '', '', '']);
    const csv = `\uFEFF${lines.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(';')).join('\n')}`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="kardex-${producto.id}.csv"`);
    res.send(csv);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/kardex/:id/pdf', requireAuth, async (req, res) => {
  try {
    const producto = await db.queryOne('SELECT * FROM kardex_productos WHERE id = ?', [req.params.id]);
    if (!producto) return res.status(404).json({ error: 'Producto no encontrado' });
    const movimientos = await db.query(
      `SELECT m.fecha, m.tipo, m.cantidad, m.nota, l.lote, l.proveedor
       FROM kardex_movimientos m LEFT JOIN kardex_lotes l ON l.id = m.lote_id
       WHERE m.producto_id = ? ORDER BY m.fecha, m.id`,
      [producto.id]
    );
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    let page = pdf.addPage([595, 842]);
    let y = 800;
    const draw = (text, size = 11) => {
      const line = String(text || '').replace(/[^\u0000-\u00FF]/g, ' ').replace(/\s+/g, ' ').trim();
      if (y < 48) {
        page = pdf.addPage([595, 842]);
        y = 800;
      }
      page.drawText(line.slice(0, 110), { x: 40, y, size, font, color: rgb(0.12, 0.17, 0.16) });
      y -= size + 6;
    };
    draw(`Kardex - ${producto.nombre}`, 16);
    draw(`Unidad: ${producto.unidad} · mínimo ${producto.stock_minimo} · saldo ${await stockDe(producto.id)}`);
    y -= 6;
    movimientos.forEach((m) => {
      draw(`${String(m.fecha).slice(0, 10)}  ${m.tipo}  ${m.cantidad}  ${m.lote || ''}  ${m.proveedor || ''}  ${m.nota || ''}`, 9);
    });
    if (!movimientos.length) draw('Sin movimientos.');
    const bytes = await pdf.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="kardex-${producto.id}.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/procesos', requireAuth, async (_req, res) => {
  try {
    const procesos = await db.query('SELECT * FROM guias_procesos ORDER BY orden, nombre');
    const docs = await db.query('SELECT id, proceso_id, tipo, titulo, etiquetas, video_url, actualizado_en FROM guias_docs ORDER BY titulo');
    const pendientes = await db.query(
      `SELECT r.*, d.titulo AS titulo_publicado
       FROM guias_revisiones r
       INNER JOIN guias_docs d ON d.id = r.doc_id
       WHERE r.estado = 'pendiente'
       ORDER BY r.creado_en`
    );
    res.json({ procesos, docs, pendientes, puede_aprobar: puedeAprobar(_req) });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/procesos', requireAuth, async (req, res) => {
  try {
    const nombre = clean(req.body?.nombre, 180);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre del proceso' });
    const result = await db.execute(
      `INSERT INTO guias_procesos (padre_id, nombre, encargado, cargos, descripcion, orden)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        parseInt(req.body?.padre_id, 10) || null,
        nombre,
        clean(req.body?.encargado, 150) || null,
        clean(req.body?.cargos, 255) || null,
        clean(req.body?.descripcion, 4000) || null,
        parseInt(req.body?.orden, 10) || 0
      ]
    );
    res.status(201).json(await db.queryOne('SELECT * FROM guias_procesos WHERE id = ?', [result.insertId]));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/guias/:id', requireAuth, async (req, res) => {
  try {
    const doc = await db.queryOne('SELECT * FROM guias_docs WHERE id = ?', [req.params.id]);
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });
    doc.tipo_label = TIPOS_GUIA[doc.tipo] || doc.tipo;
    res.json(doc);
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/guias', requireAuth, async (req, res) => {
  try {
    const titulo = clean(req.body?.titulo, 220);
    const tipo = TIPOS_GUIA[req.body?.tipo] ? req.body.tipo : '';
    if (!titulo || !tipo) return res.status(400).json({ error: 'Indica título y tipo' });
    const result = await db.execute(
      `INSERT INTO guias_docs (proceso_id, tipo, titulo, cuerpo, video_url, etiquetas)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        parseInt(req.body?.proceso_id, 10) || null,
        tipo,
        titulo,
        clean(req.body?.cuerpo, 20000) || null,
        clean(req.body?.video_url, 500) || null,
        clean(req.body?.etiquetas, 400) || null
      ]
    );
    res.status(201).json(await db.queryOne('SELECT * FROM guias_docs WHERE id = ?', [result.insertId]));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/guias/:id/revision', requireAuth, async (req, res) => {
  try {
    const doc = await db.queryOne('SELECT * FROM guias_docs WHERE id = ?', [req.params.id]);
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });
    const titulo = clean(req.body?.titulo, 220) || doc.titulo;
    await db.execute(
      `INSERT INTO guias_revisiones (doc_id, titulo, cuerpo, video_url, etiquetas, creado_por)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        doc.id,
        titulo,
        clean(req.body?.cuerpo, 20000) || null,
        clean(req.body?.video_url, 500) || null,
        clean(req.body?.etiquetas, 400) || null,
        req.session.usuarioId || null
      ]
    );
    res.status(201).json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/guias/revisiones/:id/resolver', requireAuth, async (req, res) => {
  try {
    if (!puedeAprobar(req)) return res.status(403).json({ error: 'Solo administración o calidad puede aprobar' });
    const rev = await db.queryOne('SELECT * FROM guias_revisiones WHERE id = ?', [req.params.id]);
    if (!rev || rev.estado !== 'pendiente') return res.status(404).json({ error: 'Revisión no encontrada' });
    const aprobar = req.body?.estado === 'aprobada';
    await db.execute(
      'UPDATE guias_revisiones SET estado = ?, nota_admin = ? WHERE id = ?',
      [aprobar ? 'aprobada' : 'rechazada', clean(req.body?.nota, 500) || null, rev.id]
    );
    if (aprobar) {
      await db.execute(
        'UPDATE guias_docs SET titulo = ?, cuerpo = ?, video_url = ?, etiquetas = ? WHERE id = ?',
        [rev.titulo, rev.cuerpo, rev.video_url, rev.etiquetas, rev.doc_id]
      );
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/guias-consulta', requireAuth, async (req, res) => {
  try {
    const documento = clean(req.query.documento, 30);
    if (!documento) return res.status(400).json({ error: 'Escribe la cédula' });
    const persona = await db.queryOne(
      'SELECT id, nombres, apellidos, documento, cargo FROM funcionarios WHERE documento = ? AND activo = 1',
      [documento]
    );
    if (!persona) return res.status(404).json({ error: 'No hay una ficha activa con esa cédula' });
    const cargo = String(persona.cargo || '').trim().toLowerCase();
    const procesos = await db.query('SELECT * FROM guias_procesos ORDER BY orden, nombre');
    const docs = await db.query('SELECT * FROM guias_docs ORDER BY titulo');
    const visibles = docs.filter((doc) => {
      if (doc.tipo === 'rit') return true;
      const proceso = procesos.find((p) => p.id === doc.proceso_id);
      if (!proceso) return true;
      const cargos = String(proceso.cargos || '').trim();
      if (!cargos) return true;
      if (!cargo) return false;
      return cargos.toLowerCase().split(',').map((c) => c.trim()).includes(cargo);
    });
    res.json({
      persona,
      procesos: procesos.filter((p) => visibles.some((d) => d.proceso_id === p.id) || !p.cargos),
      docs: visibles.map((d) => ({ ...d, tipo_label: TIPOS_GUIA[d.tipo] || d.tipo })),
      aviso: 'El contenido es propiedad intelectual del Instituto Neurociencias de Nariño IPS S.A.S. Úsalo solo para el trabajo en la IPS.'
    });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/facturas', requireAuth, async (_req, res) => {
  try {
    res.json(await db.query('SELECT * FROM facturas ORDER BY estado, fecha_vencimiento'));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/facturas', requireAuth, async (req, res) => {
  try {
    const tercero = clean(req.body?.tercero, 180);
    const concepto = clean(req.body?.concepto, 255);
    const fecha = fechaIso(req.body?.fecha_vencimiento);
    const tipo = req.body?.tipo === 'cobrar' ? 'cobrar' : 'pagar';
    if (!tercero || !concepto || !fecha) return res.status(400).json({ error: 'Indica tercero, concepto y vencimiento' });
    const result = await db.execute(
      `INSERT INTO facturas (tipo, tercero, numero, concepto, valor, fecha_vencimiento, alerta_dias)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [tipo, tercero, clean(req.body?.numero, 60) || null, concepto, num(req.body?.valor) || 0, fecha, parseInt(req.body?.alerta_dias, 10) || 8]
    );
    res.status(201).json(await db.queryOne('SELECT * FROM facturas WHERE id = ?', [result.insertId]));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.patch('/gestion/facturas/:id', requireAuth, async (req, res) => {
  try {
    const estado = req.body?.estado === 'cerrada' ? 'cerrada' : 'pendiente';
    await db.execute('UPDATE facturas SET estado = ? WHERE id = ?', [estado, req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/contratos-ips', requireAuth, async (_req, res) => {
  try {
    const rows = await db.query('SELECT * FROM contratos_ips WHERE activo = 1 ORDER BY fecha_terminacion');
    res.json(rows.map((r) => ({ ...r, tipo_label: TIPOS_CONTRATO_IPS[r.tipo] || r.tipo })));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/contratos-ips', requireAuth, async (req, res) => {
  try {
    const tipo = TIPOS_CONTRATO_IPS[req.body?.tipo] ? req.body.tipo : '';
    const tercero = clean(req.body?.tercero, 180);
    const fin = fechaIso(req.body?.fecha_terminacion);
    if (!tipo || !tercero || !fin) return res.status(400).json({ error: 'Indica tipo, tercero y fecha de terminación' });
    const result = await db.execute(
      `INSERT INTO contratos_ips (tipo, tercero, descripcion, fecha_inicio, fecha_terminacion, alerta_dias)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [tipo, tercero, clean(req.body?.descripcion, 255) || null, fechaIso(req.body?.fecha_inicio), fin, 32]
    );
    res.status(201).json(await db.queryOne('SELECT * FROM contratos_ips WHERE id = ?', [result.insertId]));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.delete('/gestion/contratos-ips/:id', requireAuth, async (req, res) => {
  try {
    await db.execute('UPDATE contratos_ips SET activo = 0 WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/gestion/escalas', requireAuth, async (_req, res) => {
  try {
    const rows = await db.query('SELECT * FROM escalas_salariales ORDER BY orden, nombre');
    res.json(rows.map((r) => {
      const mes = Number(r.valor_mensual);
      return { ...r, valor_mensual: mes, semestral: mes * 6, anual: mes * 12 };
    }));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/escalas', requireAuth, async (req, res) => {
  try {
    const nombre = clean(req.body?.nombre, 150);
    const valor = num(req.body?.valor_mensual);
    if (!nombre || valor == null) return res.status(400).json({ error: 'Indica nombre y valor mensual' });
    const result = await db.execute(
      'INSERT INTO escalas_salariales (nombre, valor_mensual) VALUES (?, ?)',
      [nombre, valor]
    );
    res.status(201).json(await db.queryOne('SELECT * FROM escalas_salariales WHERE id = ?', [result.insertId]));
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.delete('/gestion/escalas/:id', requireAuth, async (req, res) => {
  try {
    await db.execute('DELETE FROM escalas_salariales WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/gestion/liquidar', requireAuth, (req, res) => {
  const salario = num(req.body?.salario);
  const inicio = fechaIso(req.body?.inicio);
  const corte = fechaIso(req.body?.corte);
  if (!salario || salario <= 0 || !inicio || !corte) {
    return res.status(400).json({ error: 'Indica salario, fecha de inicio y fecha de corte' });
  }
  const data = liquidar({
    salario,
    inicio,
    corte,
    smmlv: num(req.body?.smmlv) || SMMLV_REF,
    auxilio: num(req.body?.auxilio) ?? AUXILIO_REF
  });
  const unidades = proyectarUnidades(req.body?.valor_unidad, req.body?.unidades_mes);
  res.json({ ...data, unidades, referencias: { smmlv: SMMLV_REF, auxilio: AUXILIO_REF } });
});

module.exports = router;
