export type ActiveView = 'overview' | 'dependencies' | 'incidents' | 'notifications';

export const WINDOW_PARAM_TO_MS: Readonly<Record<string, number>> = {
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '6h': 21_600_000,
  '24h': 86_400_000,
};

export const WINDOW_MS_TO_PARAM: Readonly<Record<number, string>> = {
  300_000: '5m',
  900_000: '15m',
  3_600_000: '1h',
  21_600_000: '6h',
  86_400_000: '24h',
};

export const DEFAULT_WINDOW_MS = 300_000;

export interface InvestigationUrlState {
  readonly view: ActiveView;
  readonly serviceId: string | null;
  readonly incidentId: string | null;
  readonly metric: string | null;
  readonly windowMs: number;
}

const VALID_VIEWS = new Set<string>(['overview', 'dependencies', 'incidents', 'notifications']);

export function parseInvestigationUrl(search: string): InvestigationUrlState {
  const params = new URLSearchParams(search);
  const rawView = params.get('view');
  const rawService = params.get('service');
  const rawIncident = params.get('incident');
  const rawMetric = params.get('metric');
  const rawWindow = params.get('window');

  const serviceId = rawService !== null && rawService.trim().length > 0 ? rawService.trim() : null;
  const incidentId =
    rawIncident !== null && rawIncident.trim().length > 0 ? rawIncident.trim() : null;
  const metric = rawMetric !== null && rawMetric.trim().length > 0 ? rawMetric.trim() : null;
  const windowMs =
    rawWindow !== null && WINDOW_PARAM_TO_MS[rawWindow] !== undefined
      ? WINDOW_PARAM_TO_MS[rawWindow]!
      : DEFAULT_WINDOW_MS;

  let view: ActiveView = 'overview';
  if (rawView !== null && VALID_VIEWS.has(rawView)) {
    view = rawView as ActiveView;
  } else if (incidentId !== null) {
    view = 'incidents';
  }

  return {
    view,
    serviceId,
    incidentId,
    metric,
    windowMs,
  };
}

export function buildInvestigationUrl(
  state: InvestigationUrlState,
  pathname: string = '/',
): string {
  const params = new URLSearchParams();
  if (state.view !== 'overview') {
    params.set('view', state.view);
  }
  if (state.view === 'overview' && state.serviceId !== null) {
    params.set('service', state.serviceId);
    if (state.metric !== null) {
      params.set('metric', state.metric);
    }
    const windowParam = WINDOW_MS_TO_PARAM[state.windowMs];
    if (windowParam !== undefined && state.windowMs !== DEFAULT_WINDOW_MS) {
      params.set('window', windowParam);
    }
  } else if (state.view === 'incidents' && state.incidentId !== null) {
    params.set('incident', state.incidentId);
    if (state.serviceId !== null) {
      params.set('service', state.serviceId);
    }
  }
  const qs = params.toString();
  return qs.length > 0 ? `${pathname}?${qs}` : pathname;
}
