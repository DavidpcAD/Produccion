'use client';
import { useEffect, useState, use } from 'react';
import { useRouter } from 'next/navigation';
import { PageShell, PageHeader } from '@/components/layout/Page';
import { Icon } from '@/components/ds/Icon/Icon';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Metricas, FilaGrupo, FilaPartida } from '@/lib/obras/valor-ganado';

// Presupuesto vs real de una obra con valor ganado. Todo sale de Business Central:
// presupuesto (BAC) = el del detalle de la obra (directo) más sus indirectos CI.*,
// costo real (AC) = movimientos de proyecto de consumo, avance = lo reportado en las
// líneas de producción (los indirectos toman el del costo directo).
// El cálculo está en lib/obras/valor-ganado.ts.

interface Respuesta {
  worksNo: string;
  nombre: string | null;
  total: Metricas;
  grupos: FilaGrupo[];
  indirecto: FilaGrupo | null;
  general: Metricas;
  fuera: { tarea: string; costo: number }[];
  fueraTotal: number;
  porTipo: { tipo: string; costo: number }[];
  ultimoMovimiento: string | null;
  partidasSinLineaAvance: number;
  sinProduccion: boolean;
  corte: string;
  presupuesto: { cargado: boolean; fuente?: 'bc' | 'bc-otra' | 'bi'; compania: string | null; fecha: string | null; version: string | null };
}

// Colones enteros: es una lectura de desempeño, los céntimos solo estorban.
const crc = (v: number) => `${v < 0 ? '−' : ''}₡${Math.round(Math.abs(v)).toLocaleString('es-CR')}`;
const crcN = (v: number | null) => (v === null ? '—' : crc(v));
const pct = (v: number) => `${v.toLocaleString('es-CR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const indice = (v: number | null) => (v === null ? '—' : v.toLocaleString('es-CR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fecha = (v: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('es-CR');
};
// Ahorro / sobra en verde, sobrecosto / falta en rojo.
const signo = (v: number | null) => (v === null || Math.abs(v) < 0.5 ? 'text-ds-gray-400' : v > 0 ? 'text-ds-green-ink' : 'text-ds-red-ink');
const colorCpi = (v: number | null) => (v === null ? 'text-ds-gray-400' : v >= 1 ? 'text-ds-green-ink' : 'text-ds-red-ink');

const TIPO_LABEL: Record<string, string> = { Item: 'Materiales', Resource: 'Recursos', 'G/L Account': 'Cuentas contables' };

const SIN_PROYECCION = 'Hay costo real pero el avance es 0 %: con rendimiento 0 no se puede proyectar.';
// Sin línea de producción no es "rendimiento 0": es que nadie reportó avance todavía.
const SIN_AVANCE = 'Sin avance reportado en BC: no hay con qué medir el rendimiento ni proyectar.';

function Kpi({ titulo, sigla, valor, sub, subColor, valorColor }: {
  titulo: string; sigla?: string; valor: string; sub?: React.ReactNode; subColor?: string; valorColor?: string;
}) {
  return (
    <div className="rounded-ds-lg border border-ds-gray-200 bg-ds-surface p-4 shadow-ds-01">
      <p className="text-body-sm font-semibold uppercase tracking-wide text-ds-gray-400">
        {titulo}{sigla && <span className="ml-1 text-ds-gray-300">· {sigla}</span>}
      </p>
      <p className={`mt-1 text-sub-sm font-bold ${valorColor ?? 'text-ds-ink'}`}>{valor}</p>
      {sub && <p className={`mt-0.5 text-body-sm ${subColor ?? 'text-ds-gray-400'}`}>{sub}</p>}
    </div>
  );
}

function Aviso({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-ds border border-ds-yellow-ink/30 bg-ds-yellow-soft px-4 py-3 text-label text-ds-yellow-ink">
      <span className="mt-0.5 shrink-0"><Icon name="alert" size="sm" color="currentColor" /></span>
      <span>{children}</span>
    </div>
  );
}

const PRORRATEO = 'Sin línea de producción propia: toma el avance físico del costo directo.';

function Avance({ v, sinLinea, prorrateado }: { v: number; sinLinea?: boolean; prorrateado?: boolean }) {
  if (sinLinea) return <span className="text-ds-gray-400" title="Sin avance reportado en BC (no hay línea de producción): cuenta como 0 %.">—</span>;
  return (
    <div className="flex flex-col items-end gap-1" title={prorrateado ? PRORRATEO : undefined}>
      <span>{pct(v)}</span>
      <span className="h-1 w-14 overflow-hidden rounded-full bg-ds-gray-200">
        <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.min(100, Math.max(0, v))}%` }} />
      </span>
    </div>
  );
}

// Las 9 columnas de métricas, igual para partida, grupo y total.
function Celdas({ m, sinLinea, prorrateado }: { m: Metricas; sinLinea?: boolean; prorrateado?: boolean }) {
  const td = 'px-3 py-2 text-right tabular-nums whitespace-nowrap';
  // Gasto sin avance reportado: el CPI daría 0 y se leería como "gastando de más".
  const sinAvance = !!sinLinea && m.cpi === 0;
  const motivo = sinAvance ? SIN_AVANCE : SIN_PROYECCION;
  return (
    <>
      <td className={td}>{crc(m.bac)}</td>
      <td className={td}>{crc(m.ac)}</td>
      <td className={td}><Avance v={m.avancePct} sinLinea={sinLinea} prorrateado={prorrateado} /></td>
      <td className={td}>{crc(m.ev)}</td>
      {sinAvance
        ? <td className={`${td} text-ds-gray-400`} title={SIN_AVANCE}>—</td>
        : <td className={`${td} ${signo(m.cv)}`}>{crc(m.cv)}</td>}
      {sinAvance
        ? <td className={`${td} text-ds-gray-400`} title={SIN_AVANCE}>—</td>
        : <td className={`${td} font-semibold ${colorCpi(m.cpi)}`}>{indice(m.cpi)}</td>}
      <td className={td} title={m.etc === null ? motivo : undefined}>{crcN(m.etc)}</td>
      <td className={td} title={m.eac === null ? motivo : undefined}>{crcN(m.eac)}</td>
      <td className={`${td} ${signo(m.vac)}`} title={m.vac === null ? motivo : undefined}>{crcN(m.vac)}</td>
    </>
  );
}

const COLUMNAS: { titulo: string; sigla: string }[] = [
  { titulo: 'Presupuesto', sigla: 'BAC' },
  { titulo: 'Costo real', sigla: 'AC' },
  { titulo: 'Avance', sigla: '%' },
  { titulo: 'Valor ganado', sigla: 'EV' },
  { titulo: 'Variación', sigla: 'CV' },
  { titulo: 'Rendimiento', sigla: 'CPI' },
  { titulo: 'Por gastar', sigla: 'ETC' },
  { titulo: 'Al cierre', sigla: 'EAC' },
  { titulo: 'Sobra / falta', sigla: 'VAC' },
];

const DEFINICIONES: { sigla: string; nombre: string; texto: string }[] = [
  { sigla: 'BAC', nombre: 'Presupuesto a la conclusión', texto: 'El costo aprobado para la partida, directo o indirecto, de la versión vigente del presupuesto. No se calcula.' },
  { sigla: 'AC', nombre: 'Costo real', texto: 'Lo gastado a hoy: la suma de los movimientos de proyecto de consumo de la tarea en BC (materiales, recursos y cuentas).' },
  { sigla: '%', nombre: 'Avance físico', texto: 'Cuánto está construido de verdad: lo que reporta el ingeniero en la línea de producción de la partida en BC. Los indirectos (CI.*) no se construyen: toman el avance del costo directo.' },
  { sigla: 'EV', nombre: 'Valor ganado', texto: 'BAC × % de avance. Lo que vale lo construido según el presupuesto.' },
  { sigla: 'CV', nombre: 'Variación del costo', texto: 'EV − AC. Positivo es ahorro, negativo es sobrecosto.' },
  { sigla: 'CPI', nombre: 'Rendimiento del costo', texto: 'EV ÷ AC. De 1 para arriba vas bien; abajo de 1 estás gastando de más.' },
  { sigla: 'ETC', nombre: 'Estimado para terminar', texto: '(BAC − EV) ÷ CPI. Lo que falta por gastar si se sigue rindiendo igual. Sin costo real todavía, se toma lo presupuestado.' },
  { sigla: 'EAC', nombre: 'Estimado a la conclusión', texto: 'AC + ETC. Lo que va a costar la partida al final.' },
  { sigla: 'VAC', nombre: 'Variación a la conclusión', texto: 'BAC − EAC. Lo que va a sobrar (positivo) o faltar (negativo) al cierre.' },
];

export default function PresupuestoVsRealPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [data, setData] = useState<Respuesta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/obras/${id}/valor-ganado`)
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!vivo) return;
        if (!ok) setError(d?.error || 'No se pudo calcular.');
        else setData(d as Respuesta);
      })
      .catch(() => { if (vivo) setError('No se pudo conectar con el servidor.'); })
      .finally(() => { if (vivo) setLoading(false); });
    return () => { vivo = false; };
  }, [id]);

  const t = data?.general;
  const dir = data?.total;
  const ind = data?.indirecto ?? null;
  const back = (
    <button onClick={() => router.push(`/obras/${id}`)} aria-label="Volver a la obra"
      className="p-2 rounded-ds hover:bg-ds-gray-100 transition-colors text-ds-gray-400 hover:text-ds-ink shrink-0 mt-1">
      <Icon name="chevron-left" size="sm" color="currentColor" />
    </button>
  );

  return (
    <PageShell>
      <PageHeader
        back={back}
        title="Presupuesto vs real"
        subtitle={data ? (
          <span className="break-words">
            {data.worksNo}{data.nombre ? ` · ${data.nombre}` : ''}
            {data.presupuesto.version ? ` · ${data.presupuesto.version}` : ''}
            {` · Corte ${fecha(data.corte)}`}
          </span>
        ) : undefined}
      />

      {loading ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" rounded="rounded-ds-lg" />)}
          </div>
          <Skeleton className="h-96" rounded="rounded-ds-lg" />
        </>
      ) : error || !data || !t || !dir ? (
        <div className="rounded-ds-lg border border-ds-gray-200 bg-ds-surface p-14 text-center text-label text-ds-gray-400 shadow-ds-01">
          {error ?? 'No hay datos para esta obra.'}
        </div>
      ) : !data.presupuesto.cargado ? (
        <div className="rounded-ds-lg border border-ds-gray-200 bg-ds-surface p-14 text-center text-label text-ds-gray-400 shadow-ds-01">
          La obra no tiene presupuesto cargado: sin presupuesto no hay contra qué comparar el costo real
          {data.general.ac + data.fueraTotal > 0 ? ` (lleva ${crc(data.general.ac + data.fueraTotal)} de costo real en BC).` : '.'}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi titulo="Presupuesto" sigla="BAC" valor={crc(t.bac)}
              sub={ind ? `Directo ${crc(dir.bac)} · Indirecto ${crc(ind.bac)}` : 'Costo directo'} />
            <Kpi titulo="Costo real" sigla="AC" valor={crc(t.ac)}
              sub={ind ? `Directo ${crc(dir.ac)} · Indirecto ${crc(ind.ac)}` : 'Costo directo'} />
            <Kpi titulo="Avance físico" valor={pct(t.avancePct)} sub={`Valor ganado (EV) ${crc(t.ev)}`} />
            {t.cpi === 0 ? (
              // Hay gasto pero el avance total es 0: no es rendimiento malo, es que no
              // hay avance reportado (obra sin líneas de producción o todas en 0 %).
              <Kpi titulo="Rendimiento" sigla="CPI" valor="—" sub="Sin avance reportado" />
            ) : (
              <Kpi titulo="Rendimiento" sigla="CPI" valor={indice(t.cpi)} valorColor={colorCpi(t.cpi)}
                sub={t.cpi === null ? 'Sin costo real todavía' : t.cpi >= 1 ? 'Vas bien' : 'Gastando de más'}
                subColor={t.cpi === null ? undefined : colorCpi(t.cpi)} />
            )}
            <Kpi titulo="Estimado al cierre" sigla="EAC" valor={crcN(t.eac)}
              sub={t.etc === null ? 'Sin avance reportado: no se puede proyectar' : `Falta por gastar (ETC) ${crc(t.etc)}`} />
            <Kpi titulo={t.vac === null ? 'Sobra o falta' : t.vac < 0 ? 'Va a faltar' : 'Va a sobrar'} sigla="VAC"
              valor={t.vac === null ? '—' : crc(Math.abs(t.vac))} valorColor={signo(t.vac)}
              sub={t.vac === null ? undefined : `Variación hoy (CV) ${crc(t.cv)}`} />
          </div>

          <p className="text-label text-ds-gray-500">
            {data.porTipo.length > 0 && (
              <>
                Costo real por tipo:{' '}
                {data.porTipo.map((p, i) => (
                  <span key={p.tipo}>
                    {i > 0 && <span className="text-ds-gray-300"> · </span>}
                    {TIPO_LABEL[p.tipo] ?? p.tipo} <span className="font-semibold text-ds-ink">{crc(p.costo)}</span>
                  </span>
                ))}
                <span className="text-ds-gray-300"> · </span>
              </>
            )}
            {data.ultimoMovimiento ? `Último movimiento ${fecha(data.ultimoMovimiento)}` : 'Sin movimientos de consumo'}
          </p>

          {(data.sinProduccion || data.partidasSinLineaAvance > 0 || data.fueraTotal !== 0 || data.presupuesto.fuente !== 'bc') && (
            <div className="space-y-2">
              {data.sinProduccion ? (
                <Aviso>
                  La obra no tiene líneas de producción en BC, así que no hay avance reportado: el valor ganado queda
                  en 0, y la variación, el rendimiento y la proyección salen en «—» hasta que se reporte avance.
                </Aviso>
              ) : data.partidasSinLineaAvance > 0 && (
                <Aviso>
                  {data.partidasSinLineaAvance} partida{data.partidasSinLineaAvance === 1 ? '' : 's'} del presupuesto
                  no tiene{data.partidasSinLineaAvance === 1 ? '' : 'n'} línea de producción en BC: su avance cuenta como 0 %.
                </Aviso>
              )}
              {data.fueraTotal !== 0 && (
                <Aviso>
                  {crc(data.fueraTotal)} de costo real están cargados a tareas que no están en el presupuesto
                  {ind ? '' : ' (la obra no tiene costo indirecto presupuestado, así que los CI.* caen acá)'}.
                  No entran en los totales; el detalle está al final.
                </Aviso>
              )}
              {data.presupuesto.fuente === 'bc-otra' && (
                <Aviso>
                  El presupuesto está en la compañía {data.presupuesto.compania ?? 'anterior'} de Business Central;
                  el costo real y el avance se leen de la compañía que usa el app.
                </Aviso>
              )}
              {data.presupuesto.fuente === 'bi' && (
                <Aviso>
                  El presupuesto se tomó de la réplica BI{data.presupuesto.fecha ? ` (datos al ${fecha(data.presupuesto.fecha)})` : ''} porque
                  en Business Central esta obra no tiene importes.
                </Aviso>
              )}
            </div>
          )}

          <div className="overflow-hidden rounded-ds-lg border border-ds-gray-200 bg-ds-surface shadow-ds-01">
            <div className="overflow-x-auto">
              <table className="w-full text-label">
                <thead>
                  <tr className="border-b border-ds-gray-200 bg-ds-gray-100 text-left">
                    <th className="px-3 py-2.5 text-body-sm font-semibold uppercase tracking-wide text-ds-gray-500">Código</th>
                    <th className="px-3 py-2.5 text-body-sm font-semibold uppercase tracking-wide text-ds-gray-500">Partida</th>
                    {COLUMNAS.map((c) => (
                      <th key={c.sigla} className="px-3 py-2.5 text-right align-bottom">
                        <span className="block text-body-sm font-semibold uppercase tracking-wide text-ds-gray-500">{c.titulo}</span>
                        <span className="block text-body-sm text-ds-gray-400">{c.sigla}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.grupos.map((g) => (
                    <GrupoFilas key={g.nombre} g={g} sinAvance={data.sinProduccion} />
                  ))}
                  {ind && (
                    <>
                      <tr className="border-t-2 border-ds-gray-300 bg-ds-gray-100 font-bold text-ds-ink">
                        <td className="px-3 py-2.5" colSpan={2}>Total costo directo</td>
                        <Celdas m={dir} sinLinea={data.sinProduccion} />
                      </tr>
                      <GrupoFilas g={ind} sinAvance={data.sinProduccion}
                        nota={ind.partidas.some((p) => p.avanceProrrateado) ? 'Avance: el del costo directo' : undefined} />
                    </>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-ds-gray-300 bg-ds-gray-100 font-bold text-ds-ink">
                    <td className="px-3 py-2.5" colSpan={2}>Total de la obra</td>
                    <Celdas m={t} sinLinea={data.sinProduccion} />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {data.fuera.length > 0 && (
            <div className="overflow-hidden rounded-ds-lg border border-ds-gray-200 bg-ds-surface shadow-ds-01">
              <div className="border-b border-ds-gray-200 bg-ds-gray-100 px-4 py-3">
                <h2 className="text-label font-bold text-ds-ink">Costo real fuera del presupuesto</h2>
                <p className="text-body-sm text-ds-gray-400">Movimientos de consumo cargados a tareas que no están en el presupuesto de la obra, ni directo ni indirecto.</p>
              </div>
              <table className="w-full text-label">
                <tbody>
                  {data.fuera.map((f) => (
                    <tr key={f.tarea} className="border-t border-ds-gray-100 first:border-0">
                      <td className="px-4 py-2 font-mono text-body-sm text-ds-gray-500">{f.tarea}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-ds-ink">{crc(f.costo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="rounded-ds-lg border border-ds-gray-200 bg-ds-surface shadow-ds-01">
            <div className="border-b border-ds-gray-200 bg-ds-gray-100 px-4 py-3">
              <h2 className="text-label font-bold text-ds-ink">Cómo se calcula</h2>
              <p className="text-body-sm text-ds-gray-400">
                Grupos y totales suman presupuesto, costo real y valor ganado, y con esas sumas se recalculan los índices.
                Las tarjetas de arriba son la obra completa: costo directo más indirecto.
              </p>
            </div>
            <dl className="grid gap-x-6 gap-y-3 p-4 md:grid-cols-2 xl:grid-cols-3">
              {DEFINICIONES.map((d) => (
                <div key={d.sigla}>
                  <dt className="text-label font-semibold text-ds-ink">
                    <span className="mr-1.5 font-mono text-ds-gray-500">{d.sigla}</span>{d.nombre}
                  </dt>
                  <dd className="text-body-sm text-ds-gray-500">{d.texto}</dd>
                </div>
              ))}
            </dl>
          </div>
        </>
      )}
    </PageShell>
  );
}

// sinAvance: la obra no tiene ningún avance reportado (sin líneas de producción).
function GrupoFilas({ g, nota, sinAvance }: { g: FilaGrupo; nota?: string; sinAvance?: boolean }) {
  const grupoSinAvance = !!sinAvance || g.partidas.every((p) => p.sinLineaAvance);
  return (
    <>
      <tr className="border-t border-ds-gray-200 bg-ds-gray-100/60 font-semibold text-ds-ink">
        <td className="px-3 py-2" colSpan={2}>
          {g.nombre}
          {nota && <span className="block text-body-sm font-normal text-ds-gray-400">{nota}</span>}
        </td>
        <Celdas m={g} sinLinea={grupoSinAvance} />
      </tr>
      {g.partidas.map((p: FilaPartida) => (
        <tr key={p.codigo} className="border-t border-ds-gray-100 text-ds-ink">
          <td className="px-3 py-2 font-mono text-body-sm text-ds-gray-500 whitespace-nowrap">{p.codigo}</td>
          <td className="px-3 py-2 break-words">{p.nombre}</td>
          <Celdas m={p} sinLinea={p.sinLineaAvance || !!sinAvance} prorrateado={p.avanceProrrateado} />
        </tr>
      ))}
    </>
  );
}
