import type {
  DependencyGraphNode,
  DependencyGraphResponse,
} from '@pulseboard/shared';
import { useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { describeUpstreamClue } from '../utils/format.js';
import { StatusBadge } from './StatusBadge.js';

export interface DependencyGraphPanelProps {
  readonly client: ApiClient;
  readonly refreshToken: number;
  readonly onInspectService: (serviceId: string) => void;
}

type GraphState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly graph: DependencyGraphResponse }
  | { readonly kind: 'error'; readonly message: string };

interface PositionedNode {
  readonly node: DependencyGraphNode;
  readonly x: number;
  readonly y: number;
}

const NODE_WIDTH = 176;
const NODE_HEIGHT = 56;

function shortNodeStatus(node: DependencyGraphNode): string {
  const hbLabel =
    node.status === 'healthy'
      ? 'Healthy'
      : node.status === 'stale'
        ? 'Stale heartbeat'
        : 'Awaiting';
  return node.openIncidentCount > 0
    ? `${hbLabel} · ${String(node.openIncidentCount)} open`
    : hbLabel;
}

function layoutNodes(graph: DependencyGraphResponse): {
  readonly positions: Map<string, PositionedNode>;
  readonly width: number;
  readonly height: number;
} {
  // Compute depth (longest path to a leaf dependency) so callers sit left and dependencies sit right.
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.serviceId) ?? [];
    list.push(edge.dependsOnServiceId);
    outgoing.set(edge.serviceId, list);
  }

  const depthById = new Map<string, number>();
  const visiting = new Set<string>();
  const getDepth = (id: string): number => {
    const cached = depthById.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = outgoing.get(id) ?? [];
    let maxChild = -1;
    for (const dep of deps) {
      maxChild = Math.max(maxChild, getDepth(dep));
    }
    visiting.delete(id);
    const depth = maxChild + 1;
    depthById.set(id, depth);
    return depth;
  };

  for (const node of graph.nodes) {
    getDepth(node.id);
  }

  const maxDepth = Math.max(0, ...depthById.values());
  const columns = new Map<number, DependencyGraphNode[]>();
  for (const node of graph.nodes) {
    // Invert depth so top-level callers appear in column 0 (left) and leaf dependencies on the right.
    const col = maxDepth - (depthById.get(node.id) ?? 0);
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }

  const colGap = 236;
  const rowGap = 80;
  const padX = 20;
  const padY = 20;
  const positions = new Map<string, PositionedNode>();
  let maxRows = 1;

  for (const [col, list] of columns.entries()) {
    maxRows = Math.max(maxRows, list.length);
    list.forEach((node, rowIndex) => {
      positions.set(node.id, {
        node,
        x: padX + col * colGap,
        y: padY + rowIndex * rowGap,
      });
    });
  }

  const colCount = Math.max(1, maxDepth + 1);
  return {
    positions,
    width: Math.max(460, padX * 2 + (colCount - 1) * colGap + NODE_WIDTH),
    height: Math.max(150, padY * 2 + (maxRows - 1) * rowGap + NODE_HEIGHT),
  };
}

export function DependencyGraphPanel({
  client,
  refreshToken,
  onInspectService,
}: DependencyGraphPanelProps) {
  const [state, setState] = useState<GraphState>({ kind: 'loading' });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [localReload, setLocalReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ kind: 'loading' });

    const load = async (): Promise<void> => {
      try {
        const graph = await client.getDependencyGraph(controller.signal);
        if (!active) return;
        setState({ kind: 'ready', graph });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void load();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, refreshToken, localReload]);

  const handleAddDependency = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (sourceId.length === 0 || targetId.length === 0) {
      setFormError('Select both a service and a dependency target.');
      return;
    }
    if (sourceId === targetId) {
      setFormError('A service cannot depend on itself.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      await client.addServiceDependency(sourceId, targetId);
      setSourceId('');
      setTargetId('');
      setLocalReload((n) => n + 1);
    } catch (error) {
      setFormError(describeApiError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveDependency = async (
    serviceId: string,
    dependsOnServiceId: string,
  ): Promise<void> => {
    setFormError(null);
    try {
      await client.removeServiceDependency(serviceId, dependsOnServiceId);
      setLocalReload((n) => n + 1);
    } catch (error) {
      setFormError(describeApiError(error));
    }
  };

  return (
    <section className="panel dependencies-panel" aria-labelledby="dependencies-heading">
      <div className="panel-header">
        <div>
          <h2 id="dependencies-heading">Service dependencies</h2>
        </div>
        <span className="dep-direction-legend" data-testid="dependency-direction-legend">
          Caller → Depends on
        </span>
      </div>

      {state.kind === 'loading' && <p className="state-message">Loading dependencies…</p>}

      {state.kind === 'error' && (
        <div role="alert" className="error-recovery-box">
          <p className="state-message">{state.message}</p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => setLocalReload((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}

      {state.kind === 'ready' && state.graph.nodes.length < 2 && (
        <div className="empty-state">
          <p>Register at least two services on Overview to map dependencies between them.</p>
        </div>
      )}

      {state.kind === 'ready' && state.graph.nodes.length >= 2 && (
        <>
          <form className="register-form dep-add-form" onSubmit={(e) => void handleAddDependency(e)} noValidate>
            <div className="grid-12">
              <div className="form-field col-span-6">
                <label htmlFor="dep-source-select">Service</label>
                <select
                  id="dep-source-select"
                  value={sourceId}
                  onChange={(e) => setSourceId(e.target.value)}
                >
                  <option value="">Select service…</option>
                  {state.graph.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field col-span-6">
                <label htmlFor="dep-target-select">Depends on</label>
                <select
                  id="dep-target-select"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                >
                  <option value="">Select target…</option>
                  {state.graph.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {formError !== null && (
              <p role="alert" className="form-error">
                {formError}
              </p>
            )}
            <div className="form-actions">
              <button type="submit" className="btn btn-primary btn-compact" disabled={submitting}>
                {submitting ? 'Adding…' : 'Add dependency'}
              </button>
            </div>
          </form>

          {(() => {
            const { positions, width, height } = layoutNodes(state.graph);
            const nameById = new Map(state.graph.nodes.map((n) => [n.id, n.name]));
            const selectedNode =
              selectedNodeId !== null ? positions.get(selectedNodeId)?.node : undefined;

            return (
              <>
                <div className="graph-canvas-well">
                  <svg
                    className="dependency-svg"
                    viewBox={`0 0 ${String(width)} ${String(height)}`}
                    width={width}
                    height={height}
                    role="img"
                    aria-label="Service dependency topology diagram"
                  >
                    <defs>
                      <marker
                        id="dep-arrow"
                        viewBox="0 0 10 10"
                        refX="9"
                        refY="5"
                        markerWidth="7"
                        markerHeight="7"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
                      </marker>
                      <marker
                        id="dep-arrow-active"
                        viewBox="0 0 10 10"
                        refX="9"
                        refY="5"
                        markerWidth="7"
                        markerHeight="7"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
                      </marker>
                    </defs>

                    {state.graph.edges.map((edge) => {
                      const from = positions.get(edge.serviceId);
                      const to = positions.get(edge.dependsOnServiceId);
                      if (from === undefined || to === undefined) return null;
                      const isConnected =
                        selectedNodeId !== null &&
                        (edge.serviceId === selectedNodeId ||
                          edge.dependsOnServiceId === selectedNodeId);
                      const x1 = from.x + NODE_WIDTH;
                      const y1 = from.y + NODE_HEIGHT / 2;
                      const x2 = to.x;
                      const y2 = to.y + NODE_HEIGHT / 2;
                      const midX = (x1 + x2) / 2;
                      return (
                        <path
                          key={`${edge.serviceId}->${edge.dependsOnServiceId}`}
                          d={`M ${String(x1)} ${String(y1)} C ${String(midX)} ${String(y1)}, ${String(midX)} ${String(y2)}, ${String(x2)} ${String(y2)}`}
                          fill="none"
                          stroke={isConnected ? 'var(--accent)' : 'var(--text-muted)'}
                          strokeWidth={isConnected ? '2.25' : '1.5'}
                          opacity={selectedNodeId !== null && !isConnected ? '0.45' : '1'}
                          markerEnd={isConnected ? 'url(#dep-arrow-active)' : 'url(#dep-arrow)'}
                        />
                      );
                    })}

                    {Array.from(positions.values()).map(({ node, x, y }) => {
                      const isSelected = node.id === selectedNodeId;
                      const strokeColor = isSelected
                        ? 'var(--accent)'
                        : node.openIncidentCount > 0
                          ? 'var(--status-danger)'
                          : node.status === 'stale'
                            ? 'var(--status-warn)'
                            : node.status === 'healthy'
                              ? 'var(--status-ok)'
                              : 'var(--border-strong)';
                      return (
                        <g
                          key={node.id}
                          className="graph-node"
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          aria-label={`Inspect dependency context for ${node.name}`}
                          transform={`translate(${String(x)}, ${String(y)})`}
                          onClick={() => setSelectedNodeId(node.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedNodeId(node.id);
                            }
                          }}
                        >
                          <title>{`${node.name} — ${describeUpstreamClue(node.status, node.openIncidentCount)}`}</title>
                          <rect
                            width={NODE_WIDTH}
                            height={NODE_HEIGHT}
                            rx="6"
                            fill="var(--bg-panel)"
                            stroke={strokeColor}
                            strokeWidth={isSelected ? '2.5' : '1.5'}
                          />
                          <text x="12" y="24" fill="var(--text-primary)" fontSize="12.5" fontWeight="600">
                            {node.name.length > 19 ? `${node.name.slice(0, 18)}…` : node.name}
                          </text>
                          <text x="12" y="42" fill="var(--text-secondary)" fontSize="11">
                            {shortNodeStatus(node)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                {selectedNode === undefined ? (
                  <p className="graph-hint">
                    Select any service node or row below to inspect its upstream dependencies and
                    affected downstream services.
                  </p>
                ) : (() => {
                  const dependsOn = state.graph.edges
                    .filter((e) => e.serviceId === selectedNode.id)
                    .map((e) => positions.get(e.dependsOnServiceId)?.node)
                    .filter((n): n is DependencyGraphNode => n !== undefined);
                  const affectedDownstream = state.graph.edges
                    .filter((e) => e.dependsOnServiceId === selectedNode.id)
                    .map((e) => positions.get(e.serviceId)?.node)
                    .filter((n): n is DependencyGraphNode => n !== undefined);
                  const affectedUpstream = dependsOn.filter(
                    (n) => n.status === 'stale' || n.openIncidentCount > 0,
                  );

                  return (
                    <div className="graph-selection-card" aria-label="Selected dependency node">
                      <div className="service-header-top">
                        <div className="detail-title-row">
                          <h3>{selectedNode.name}</h3>
                          <StatusBadge status={selectedNode.status} />
                          <span
                            className="service-incident-state"
                            data-open={selectedNode.openIncidentCount > 0 ? 'true' : 'false'}
                          >
                            {selectedNode.openIncidentCount > 0
                              ? `${String(selectedNode.openIncidentCount)} open ${selectedNode.openIncidentCount === 1 ? 'incident' : 'incidents'}`
                              : 'No open incidents'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => onInspectService(selectedNode.id)}
                        >
                          Open service detail
                        </button>
                      </div>

                      {affectedUpstream.length > 0 && (
                        <div className="root-cause-banner dep-clue-banner" role="status">
                          <strong>Upstream clue:</strong>{' '}
                          {affectedUpstream.map((node, i) => (
                            <span key={node.id}>
                              {i > 0 ? '; ' : ''}
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => setSelectedNodeId(node.id)}
                              >
                                {node.name}
                              </button>{' '}
                              ({describeUpstreamClue(node.status, node.openIncidentCount)})
                            </span>
                          ))}
                        </div>
                      )}

                      <dl className="meta-grid dep-context-grid">
                        <div>
                          <dt>Depends on (upstream)</dt>
                          <dd>
                            {dependsOn.length === 0 ? (
                              <span className="impact-empty">None</span>
                            ) : (
                              dependsOn.map((dep, i) => (
                                <span key={dep.id}>
                                  {i > 0 ? ', ' : ''}
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => setSelectedNodeId(dep.id)}
                                  >
                                    {dep.name}
                                  </button>{' '}
                                  <span className="dep-inline-clue">
                                    ({describeUpstreamClue(dep.status, dep.openIncidentCount)})
                                  </span>
                                </span>
                              ))
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Affected downstream</dt>
                          <dd>
                            {affectedDownstream.length === 0 ? (
                              <span className="impact-empty">None</span>
                            ) : (
                              affectedDownstream.map((down, i) => (
                                <span key={down.id}>
                                  {i > 0 ? ', ' : ''}
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => setSelectedNodeId(down.id)}
                                  >
                                    {down.name}
                                  </button>
                                </span>
                              ))
                            )}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  );
                })()}

                <div className="sub-section">
                  <h3>Dependencies</h3>
                  {state.graph.edges.length === 0 ? (
                    <p className="empty-inline">No dependencies mapped yet.</p>
                  ) : (
                    <div className="table-well">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th scope="col">Service</th>
                            <th scope="col">Depends on</th>
                            <th scope="col">Upstream state</th>
                            <th scope="col" className="num-col">
                              Action
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {state.graph.edges.map((edge) => {
                            const targetNode = positions.get(edge.dependsOnServiceId)?.node;
                            const isRowSelected =
                              selectedNodeId === edge.serviceId ||
                              selectedNodeId === edge.dependsOnServiceId;
                            return (
                              <tr
                                key={`${edge.serviceId}->${edge.dependsOnServiceId}`}
                                data-selected={isRowSelected ? 'true' : undefined}
                              >
                                <td>
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => setSelectedNodeId(edge.serviceId)}
                                  >
                                    {nameById.get(edge.serviceId) ?? edge.serviceId}
                                  </button>
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => setSelectedNodeId(edge.dependsOnServiceId)}
                                  >
                                    {nameById.get(edge.dependsOnServiceId) ??
                                      edge.dependsOnServiceId}
                                  </button>
                                </td>
                                <td>
                                  {targetNode !== undefined && (
                                    <span className="dep-state-cell">
                                      <StatusBadge status={targetNode.status} />
                                      {targetNode.openIncidentCount > 0 && (
                                        <span className="incident-pill tabular">
                                          {targetNode.openIncidentCount} open
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </td>
                                <td className="num-col">
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-compact"
                                    onClick={() =>
                                      void handleRemoveDependency(
                                        edge.serviceId,
                                        edge.dependsOnServiceId,
                                      )
                                    }
                                  >
                                    Remove
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            );
          })()}
        </>
      )}
    </section>
  );
}
