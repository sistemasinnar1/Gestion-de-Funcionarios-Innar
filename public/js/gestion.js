(function () {
  const TITULOS = {
    kardex: 'Kardex',
    guias: 'Guías y organigrama',
    calculos: 'Calculadoras',
    facturas: 'Facturas y contratos'
  };
  let tab = 'kardex';
  let kardexActual = null;
  let procesosCache = [];

  function app() { return window.innarApp || {}; }
  const $ = (id) => (app().$ ? app().$(id) : document.getElementById(id));
  const apiFetch = (...args) => app().apiFetch(...args);
  const escapeHtml = (v) => (app().escapeHtml ? app().escapeHtml(v) : String(v ?? ''));
  const formatFecha = (v) => (app().formatFecha ? app().formatFecha(v) : String(v || ''));
  const showView = (id) => app().showView(id);
  const setError = (id, msg) => app().setError(id, msg);

  function pesos(n) {
    return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(n) || 0);
  }

  function mostrarTab(nombre) {
    tab = nombre;
    $('gestionKardex')?.classList.toggle('hidden', nombre !== 'kardex');
    $('gestionGuias')?.classList.toggle('hidden', nombre !== 'guias');
    $('gestionCalculos')?.classList.toggle('hidden', nombre !== 'calculos');
    $('gestionFacturas')?.classList.toggle('hidden', nombre !== 'facturas');
    if ($('gestionTitulo')) $('gestionTitulo').textContent = TITULOS[nombre] || 'Gestión';
    if (nombre === 'kardex') cargarKardex();
    if (nombre === 'guias') cargarGuias();
    if (nombre === 'calculos') cargarEscalas();
    if (nombre === 'facturas') {
      cargarFacturas();
      cargarContratosIps();
    }
  }

  function abrirGestion(hash) {
    showView('view-gestion');
    const nombre = String(hash || location.hash).split('/')[1] || 'kardex';
    const tabNombre = TITULOS[nombre] ? nombre : 'kardex';
    if (location.hash !== `#gestion/${tabNombre}`) {
      history.pushState({ view: 'gestion', tab: tabNombre }, '', `#gestion/${tabNombre}`);
    }
    mostrarTab(tabNombre);
  }

  window.abrirGestion = abrirGestion;

  async function cargarKardex() {
    setError('gestionError', '');
    const el = $('kardexLista');
    if (!el) return;
    try {
      const res = await apiFetch('/api/gestion/kardex');
      const data = await res.json();
      if (!res.ok) {
        setError('gestionError', data.error || 'No se pudo cargar el kardex');
        return;
      }
      el.innerHTML = (data || []).map((p) => {
        const bajo = Number(p.stock) < Number(p.stock_minimo);
        return `<button type="button" class="org-task" data-kardex="${p.id}">
          <h5>${escapeHtml(p.nombre)}</h5>
          <div class="org-task-meta">
            <span class="org-pill">${escapeHtml(p.tipo)}</span>
            <span class="org-pill ${bajo ? 'is-late' : ''}">Stock ${p.stock} ${escapeHtml(p.unidad)}</span>
            <span class="org-pill">Mínimo ${p.stock_minimo}</span>
          </div>
        </button>`;
      }).join('') || '<p class="hv-empty-table">Aún no hay artículos.</p>';
    } catch (_) {
      setError('gestionError', 'Error de conexión');
    }
  }

  async function abrirProducto(id) {
    const box = $('kardexDetalle');
    if (!box) return;
    const res = await apiFetch(`/api/gestion/kardex/${id}`);
    const data = await res.json();
    if (!res.ok) {
      setError('gestionError', data.error || 'No se pudo abrir el artículo');
      return;
    }
    kardexActual = data;
    const movs = (data.movimientos || []).map((m) => `<tr>
      <td>${formatFecha(m.fecha)}</td>
      <td>${m.tipo === 'entrada' ? 'Entrada' : 'Salida'}</td>
      <td>${m.cantidad}</td>
      <td>${escapeHtml(m.proveedor || '')}</td>
      <td>${escapeHtml(m.lote || '')}</td>
      <td>${escapeHtml(m.registro_invima || '')}</td>
      <td>${escapeHtml(m.nota || m.lote_desc || '')}</td>
    </tr>`).join('');
    box.classList.remove('hidden');
    box.innerHTML = `<div class="hv-panel-head">
      <div>
        <h3 class="hv-section-title">${escapeHtml(data.producto.nombre)}</h3>
        <p class="hv-slots-sub">Saldo ${data.producto.stock} ${escapeHtml(data.producto.unidad)}. Cada entrada puede tener proveedor, lote e INVIMA distintos.</p>
      </div>
      <div class="hv-slots-actions">
        <button type="button" class="btn-soft" id="btnKxMov">Entrada o salida</button>
        <a class="btn-soft" href="/api/gestion/kardex/${id}/excel">Excel</a>
        <a class="btn-soft" href="/api/gestion/kardex/${id}/pdf" target="_blank">PDF</a>
      </div>
    </div>
    <div class="hv-table-wrap"><table class="hv-table"><thead><tr>
      <th>Fecha</th><th>Tipo</th><th>Cantidad</th><th>Proveedor</th><th>Lote</th><th>INVIMA</th><th>Nota</th>
    </tr></thead><tbody>${movs || '<tr><td colspan="7">Sin movimientos.</td></tr>'}</tbody></table></div>`;
    $('btnKxMov')?.addEventListener('click', () => abrirMovimiento(data));
  }

  function abrirMovimiento(data) {
    $('formKardexMov')?.reset();
    $('kxMovProducto').value = data.producto.id;
    $('kxFecha').value = new Date().toISOString().slice(0, 10);
    const sel = $('kxLoteId');
    if (sel) {
      sel.innerHTML = '<option value="">Sin lote específico</option>' + (data.lotes || []).map((l) =>
        `<option value="${l.id}">${escapeHtml([l.proveedor, l.lote, l.registro_invima].filter(Boolean).join(' · ') || 'Lote ' + l.id)}</option>`
      ).join('');
    }
    syncMovCampos();
    setError('kxMovError', '');
    $('dlgKardexMov')?.showModal();
  }

  function syncMovCampos() {
    const entrada = $('kxMovTipo')?.value !== 'salida';
    if ($('kxEntradaCampos')) $('kxEntradaCampos').hidden = !entrada;
    if ($('kxSalidaLote')) $('kxSalidaLote').hidden = entrada;
  }

  async function cargarGuias() {
    setError('gestionError', '');
    try {
      const res = await apiFetch('/api/gestion/procesos');
      const data = await res.json();
      if (!res.ok) {
        setError('gestionError', data.error || 'No se pudieron cargar las guías');
        return;
      }
      procesosCache = data.procesos || [];
      const sel = $('guiaProceso');
      if (sel) {
        sel.innerHTML = '<option value="">Sin proceso</option>' + procesosCache.map((p) =>
          `<option value="${p.id}">${escapeHtml(p.nombre)}</option>`).join('');
      }
      const pendientes = data.pendientes || [];
      $('guiasPendientes').innerHTML = pendientes.length && data.puede_aprobar
        ? pendientes.map((r) => `<article class="org-task">
            <h5>Edición pendiente: ${escapeHtml(r.titulo)}</h5>
            <p>${escapeHtml(r.cuerpo || '')}</p>
            <div class="org-task-actions">
              <button type="button" data-rev="${r.id}" data-estado="aprobada">Aprobar</button>
              <button type="button" data-rev="${r.id}" data-estado="rechazada">Rechazar</button>
            </div>
          </article>`).join('')
        : (pendientes.length ? '<p class="hv-slots-sub">Hay ediciones esperando aprobación de administración o calidad.</p>' : '');
      const docs = data.docs || [];
      $('guiasMapa').innerHTML = procesosCache.map((p) => {
        const hijos = docs.filter((d) => d.proceso_id === p.id);
        return `<article class="org-task">
          <h5>${escapeHtml(p.nombre)}</h5>
          <p>${escapeHtml(p.encargado || 'Sin encargado')}${p.cargos ? ` · cargos: ${escapeHtml(p.cargos)}` : ''}</p>
          <div class="org-task-meta">${hijos.map((d) => `<button type="button" class="org-pill" data-guia="${d.id}">${escapeHtml(d.titulo)}</button>`).join('') || '<span class="org-pill">Sin documentos</span>'}</div>
        </article>`;
      }).join('') || '<p class="hv-empty-table">Aún no hay procesos.</p>';
    } catch (_) {
      setError('gestionError', 'Error de conexión');
    }
  }

  async function verGuia(id, comoRevision) {
    const res = await apiFetch(`/api/gestion/guias/${id}`);
    const doc = await res.json();
    if (!res.ok) return;
    $('guiaDocId').value = comoRevision ? id : '';
    $('guiaDlgTitulo').textContent = comoRevision ? 'Proponer edición' : 'Documento publicado';
    $('guiaTipo').value = doc.tipo;
    $('guiaProceso').value = doc.proceso_id || '';
    $('guiaTitulo').value = doc.titulo || '';
    $('guiaCuerpo').value = doc.cuerpo || '';
    $('guiaVideo').value = doc.video_url || '';
    $('guiaTags').value = doc.etiquetas || '';
    setError('guiaError', '');
    $('dlgGuia')?.showModal();
  }

  async function cargarEscalas() {
    const el = $('escalasTabla');
    if (!el) return;
    const res = await apiFetch('/api/gestion/escalas');
    const data = await res.json();
    if (!res.ok) return;
    el.innerHTML = `<table class="hv-table"><thead><tr>
      <th>Escala</th><th>Mensual</th><th>Semestral</th><th>Anual</th><th></th>
    </tr></thead><tbody>${(data || []).map((e) => `<tr>
      <td>${escapeHtml(e.nombre)}</td>
      <td>${pesos(e.valor_mensual)}</td>
      <td>${pesos(e.semestral)}</td>
      <td>${pesos(e.anual)}</td>
      <td><button type="button" data-escala-del="${e.id}">Quitar</button></td>
    </tr>`).join('') || '<tr><td colspan="5">Sin escalas.</td></tr>'}</tbody></table>`;
  }

  function pintarLiquidacion(data) {
    const el = $('liqResultado');
    if (!el) return;
    el.innerHTML = `<dl class="hv-ficha-grid">${[
      ['Días del periodo', data.dias],
      ['Base (salario + auxilio)', pesos(data.base)],
      ['Auxilio aplicado', data.derechoAuxilio ? pesos(data.auxilio) : 'No aplica (supera 2 salarios mínimos)'],
      ['Cesantía', pesos(data.cesantias)],
      ['Intereses de cesantía', pesos(data.intereses)],
      ['Prima del periodo', pesos(data.prima)],
      ['Dotación', data.dotacion ? `Sí. Entregas: ${data.entregasDotacion.join(', ')}` : 'No. El salario supera 2 salarios mínimos']
    ].map(([k, v]) => `<div class="hv-ficha-item"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  }

  async function cargarFacturas() {
    const el = $('facturasTabla');
    if (!el) return;
    const res = await apiFetch('/api/gestion/facturas');
    const data = await res.json();
    if (!res.ok) return;
    el.innerHTML = `<table class="hv-table"><thead><tr>
      <th>Tipo</th><th>Tercero</th><th>Concepto</th><th>Valor</th><th>Vence</th><th>Estado</th><th></th>
    </tr></thead><tbody>${(data || []).map((f) => `<tr>
      <td>${f.tipo === 'cobrar' ? 'Cobrar' : 'Pagar'}</td>
      <td>${escapeHtml(f.tercero)}</td>
      <td>${escapeHtml(f.concepto)}</td>
      <td>${pesos(f.valor)}</td>
      <td>${formatFecha(f.fecha_vencimiento)}</td>
      <td>${f.estado === 'cerrada' ? 'Cerrada' : 'Pendiente'}</td>
      <td>${f.estado === 'pendiente' ? `<button type="button" data-fac-cerrar="${f.id}">Marcar ${f.tipo === 'cobrar' ? 'cobrada' : 'pagada'}</button>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="7">Sin facturas.</td></tr>'}</tbody></table>`;
  }

  async function cargarContratosIps() {
    const el = $('ipsTabla');
    if (!el) return;
    const res = await apiFetch('/api/gestion/contratos-ips');
    const data = await res.json();
    if (!res.ok) return;
    el.innerHTML = `<table class="hv-table"><thead><tr>
      <th>Tipo</th><th>Tercero</th><th>Terminación</th><th></th>
    </tr></thead><tbody>${(data || []).map((c) => `<tr>
      <td>${escapeHtml(c.tipo_label || c.tipo)}</td>
      <td>${escapeHtml(c.tercero)}</td>
      <td>${formatFecha(c.fecha_terminacion)}</td>
      <td><button type="button" data-ips-quitar="${c.id}">Quitar</button></td>
    </tr>`).join('') || '<tr><td colspan="4">Sin contratos de la IPS.</td></tr>'}</tbody></table>`;
  }

  window.setupGestion = function setupGestion() {
    document.querySelectorAll('[data-gestion]').forEach((btn) => {
      btn.addEventListener('click', () => abrirGestion(`#gestion/${btn.getAttribute('data-gestion')}`));
    });
    $('btnGestionVolver')?.addEventListener('click', () => {
      showView('view-home');
      history.pushState({ view: 'home' }, '', '#');
    });
    $('btnKardexNuevo')?.addEventListener('click', () => {
      $('formKardexProducto')?.reset();
      setError('kxProdError', '');
      $('dlgKardexProducto')?.showModal();
    });
    $('btnKxProdCerrar')?.addEventListener('click', () => $('dlgKardexProducto')?.close());
    $('formKardexProducto')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/kardex/productos', {
        method: 'POST',
        body: JSON.stringify({
          nombre: $('kxNombre').value,
          tipo: $('kxTipo').value,
          unidad: $('kxUnidad').value,
          stock_minimo: $('kxMinimo').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('kxProdError', data.error || 'No se pudo guardar');
      $('dlgKardexProducto').close();
      cargarKardex();
    });
    $('kardexLista')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-kardex]');
      if (btn) abrirProducto(btn.getAttribute('data-kardex'));
    });
    $('kxMovTipo')?.addEventListener('change', syncMovCampos);
    $('btnKxMovCerrar')?.addEventListener('click', () => $('dlgKardexMov')?.close());
    $('formKardexMov')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const entrada = $('kxMovTipo').value !== 'salida';
      const res = await apiFetch('/api/gestion/kardex/movimientos', {
        method: 'POST',
        body: JSON.stringify({
          producto_id: $('kxMovProducto').value,
          tipo: $('kxMovTipo').value,
          cantidad: $('kxCantidad').value,
          fecha: $('kxFecha').value,
          proveedor: entrada ? $('kxProveedor').value : '',
          lote: entrada ? $('kxLote').value : '',
          registro_invima: entrada ? $('kxInvima').value : '',
          descripcion: entrada ? $('kxLoteDesc').value : '',
          fecha_vencimiento: entrada ? $('kxLoteVence').value : '',
          lote_id: entrada ? '' : $('kxLoteId').value,
          nota: $('kxNota').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('kxMovError', data.error || 'No se pudo registrar');
      $('dlgKardexMov').close();
      cargarKardex();
      abrirProducto($('kxMovProducto').value);
    });

    $('btnProcesoNuevo')?.addEventListener('click', () => {
      $('formProceso')?.reset();
      setError('prError', '');
      $('dlgProceso')?.showModal();
    });
    $('btnPrCerrar')?.addEventListener('click', () => $('dlgProceso')?.close());
    $('formProceso')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/procesos', {
        method: 'POST',
        body: JSON.stringify({
          nombre: $('prNombre').value,
          encargado: $('prEncargado').value,
          cargos: $('prCargos').value,
          descripcion: $('prDesc').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('prError', data.error || 'No se pudo guardar');
      $('dlgProceso').close();
      cargarGuias();
    });
    $('btnGuiaNueva')?.addEventListener('click', () => {
      $('formGuia')?.reset();
      $('guiaDocId').value = '';
      $('guiaDlgTitulo').textContent = 'Nuevo documento';
      setError('guiaError', '');
      $('dlgGuia')?.showModal();
    });
    $('btnGuiaCerrar')?.addEventListener('click', () => $('dlgGuia')?.close());
    $('formGuia')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('guiaDocId').value;
      const body = {
        proceso_id: $('guiaProceso').value,
        tipo: $('guiaTipo').value,
        titulo: $('guiaTitulo').value,
        cuerpo: $('guiaCuerpo').value,
        video_url: $('guiaVideo').value,
        etiquetas: $('guiaTags').value
      };
      const res = await apiFetch(id ? `/api/gestion/guias/${id}/revision` : '/api/gestion/guias', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!res.ok) return setError('guiaError', data.error || 'No se pudo guardar');
      $('dlgGuia').close();
      cargarGuias();
    });
    $('guiasMapa')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-guia]');
      if (btn) verGuia(btn.getAttribute('data-guia'), true);
    });
    $('guiasPendientes')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-rev]');
      if (!btn) return;
      const res = await apiFetch(`/api/gestion/guias/revisiones/${btn.getAttribute('data-rev')}/resolver`, {
        method: 'POST',
        body: JSON.stringify({ estado: btn.getAttribute('data-estado') })
      });
      if (res.ok) cargarGuias();
    });
    $('btnGuiaCedula')?.addEventListener('click', async () => {
      const documento = $('guiaCedula').value.trim();
      const box = $('guiasConsulta');
      const res = await apiFetch(`/api/gestion/guias-consulta?documento=${encodeURIComponent(documento)}`);
      const data = await res.json();
      if (!res.ok) {
        setError('gestionError', data.error || 'No se pudo consultar');
        return;
      }
      setError('gestionError', '');
      box.classList.remove('hidden');
      box.innerHTML = `<h3 class="hv-section-title">${escapeHtml(data.persona.nombres)} ${escapeHtml(data.persona.apellidos)} · ${escapeHtml(data.persona.cargo || 'sin cargo')}</h3>
        <p class="hv-slots-sub">${escapeHtml(data.aviso)}</p>
        ${(data.docs || []).map((d) => `<article class="org-task"><h5>${escapeHtml(d.tipo_label)} · ${escapeHtml(d.titulo)}</h5><p>${escapeHtml(d.cuerpo || '')}</p>${d.video_url ? `<p><a href="${escapeHtml(d.video_url)}" target="_blank" rel="noopener">Ver video</a></p>` : ''}<p class="hv-slots-sub">${escapeHtml(d.etiquetas || '')}</p></article>`).join('') || '<p>No hay guías para este cargo.</p>'}`;
    });

    $('formLiquidar')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/liquidar', {
        method: 'POST',
        body: JSON.stringify({
          salario: $('liqSalario').value,
          inicio: $('liqInicio').value,
          corte: $('liqCorte').value,
          smmlv: $('liqSmmlv').value,
          auxilio: $('liqAuxilio').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('gestionError', data.error || 'No se pudo calcular');
      setError('gestionError', '');
      pintarLiquidacion(data);
    });
    $('formUnidades')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const valor = Number($('uniValor').value) || 0;
      const cant = Number($('uniCantidad').value) || 0;
      const mensual = valor * cant;
      $('uniResultado').innerHTML = `<dl class="hv-ficha-grid">${[
        ['Mensual', pesos(mensual)],
        ['Semestral', pesos(mensual * 6)],
        ['Anual', pesos(mensual * 12)]
      ].map(([k, v]) => `<div class="hv-ficha-item"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
    });
    $('formEscala')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/escalas', {
        method: 'POST',
        body: JSON.stringify({ nombre: $('escalaNombre').value, valor_mensual: $('escalaValor').value })
      });
      if (res.ok) {
        $('formEscala').reset();
        cargarEscalas();
      }
    });
    $('escalasTabla')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-escala-del]');
      if (!btn) return;
      await apiFetch(`/api/gestion/escalas/${btn.getAttribute('data-escala-del')}`, { method: 'DELETE' });
      cargarEscalas();
    });

    $('formFactura')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/facturas', {
        method: 'POST',
        body: JSON.stringify({
          tipo: $('facTipo').value,
          tercero: $('facTercero').value,
          numero: $('facNumero').value,
          concepto: $('facConcepto').value,
          valor: $('facValor').value,
          fecha_vencimiento: $('facVence').value,
          alerta_dias: $('facAlerta').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('gestionError', data.error || 'No se pudo guardar');
      $('formFactura').reset();
      $('facAlerta').value = '8';
      cargarFacturas();
    });
    $('facturasTabla')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-fac-cerrar]');
      if (!btn) return;
      await apiFetch(`/api/gestion/facturas/${btn.getAttribute('data-fac-cerrar')}`, {
        method: 'PATCH',
        body: JSON.stringify({ estado: 'cerrada' })
      });
      cargarFacturas();
    });
    $('formContratoIps')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await apiFetch('/api/gestion/contratos-ips', {
        method: 'POST',
        body: JSON.stringify({
          tipo: $('ipsTipo').value,
          tercero: $('ipsTercero').value,
          descripcion: $('ipsDesc').value,
          fecha_inicio: $('ipsInicio').value,
          fecha_terminacion: $('ipsFin').value
        })
      });
      const data = await res.json();
      if (!res.ok) return setError('gestionError', data.error || 'No se pudo guardar');
      $('formContratoIps').reset();
      cargarContratosIps();
    });
    $('ipsTabla')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ips-quitar]');
      if (!btn || !confirm('¿Quitar este contrato de la lista de avisos?')) return;
      await apiFetch(`/api/gestion/contratos-ips/${btn.getAttribute('data-ips-quitar')}`, { method: 'DELETE' });
      cargarContratosIps();
    });
  };
})();
