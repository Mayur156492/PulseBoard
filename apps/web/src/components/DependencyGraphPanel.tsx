import type {
  DependencyGraphNode,
  DependencyGraphResponse,
} from '@pulseboard/shared';
import { useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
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

const NODE_WIDTH = 170;
const NODE_HEIGHT = 56;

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

  const colGap = 230;
  const rowGap = 84;
  const padX = 24;
  const padY = 24;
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
    width: Math.max(480, padX * 2 + (colCount - 1) * colGap + NODE_WIDTH),
    height: Math.max(160, padY * 2 + (maxRows - 1) * rowGap + NODE_HEIGHT),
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
          <p className="panel-subtitle">
            Directed dependency topology used to identify upstream root causes and downstream blast
            radius.
          </p>
        </div>
      </div>

      {state.kind === 'loading' && <p className="state-message">Loading dependency graph…</p>}

      {state.kind === 'error' && (
        <p role="alert" className="state-message">
          {state.message}
        </p>
      )}

      {state.kind === 'ready' && state.graph.nodes.length < 2 && (
        <div className="empty-state">
          <p>Register at least two services to map dependencies between them.</p>
        </div>
      )}

      {state.kind === 'ready' && state.graph.nodes.length >= 2 && (
        <>
          <form className="register-form" onSubmit={(e) => void handleAddDependency(e)} noValidate>
            <div className="rule-form-grid">
              <div className="form-field">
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
              <div className="form-field">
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
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Adding…' : 'Add dependency'}
              </button>
            </div>
          </form>

          {(() => {
            const { positions, width, height } = layoutNodes(state.graph);
            const nameById = new Map(state.graph.nodes.map((n) => [n.id, n.name]));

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
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
                      </marker>
                    </defs>

                    {state.graph.edges.map((edge) => {
                      const from = positions.get(edge.serviceId);
                      const to = positions.get(edge.dependsOnServiceId);
                      if (from === undefined || to === undefined) return null;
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
                          stroke="#64748b"
                          strokeWidth="1.75"
                          markerEnd="url(#dep-arrow)"
                        />
                      );
                    })}

                    {Array.from(positions.values()).map(({ node, x, y }) => {
                      const isSelected = node.id === selectedNodeId;
                      const strokeColor = isSelected
                        ? 'var(--accent)'
                        : node.openIncidentCount > 0
                          ? '#f87171'
                          : node.status === 'stale'
                            ? '#f59e0b'
                            : node.status === 'healthy'
                              ? '#34d399'
                              : '#475569';
                      return (
                        <g
                          key={node.id}
                          className="graph-node"
                          role="button"
                          tabIndex={0}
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
                          <rect
                            width={NODE_WIDTH}
                            height={NODE_HEIGHT}
                            rx="8"
                            fill="var(--bg-panel)"
                            stroke={strokeColor}
                            strokeWidth={isSelected ? '2.5' : '1.5'}
                          />
                          <text x="12" y="24" fill="var(--text-primary)" fontSize="13" fontWeight="600">
                            {node.name.length > 18 ? `${node.name.slice(0, 17)}…` : node.name}
                          </text>
                          <text x="12" y="42" fill="var(--text-secondary)" fontSize="11">
                            {node.status}
                            {node.openIncidentCount > 0
                              ? ` · ${String(node.openIncidentCount)} open`
                              : ''}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                {(() => {
                  const selectedNode =
                    selectedNodeId !== null ? positions.get(selectedNodeId)?.node : undefined;
                  if (selectedNode === undefined) {
                    return (
                      <p className="graph-hint">
                        Click any service node above to inspect what it depends on and its
                        affected downstream services.
                      </p>
                    );
                  }
                  const dependsOn = state.graph.edges
                    .filter((e) => e.serviceId === selectedNode.id)
                    .map((e) => positions.get(e.dependsOnServiceId)?.node)
                    .filter((n): n is DependencyGraphNode => n !== undefined);
                  const affectedDownstream = state.graph.edges
                    .filter((e) => e.dependsOnServiceId === selectedNode.id)
                    .map((e) => positions.get(e.serviceId)?.node)
                    .filter((n): n is DependencyGraphNode => n !== undefined);

                  return (
                    <div className="graph-selection-card" aria-label="Selected dependency node">
                      <div className="panel-header">
                        <div className="detail-title-row">
                          <h3>{selectedNode.name}</h3>
                          <StatusBadge status={selectedNode.status} />
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => onInspectService(selectedNode.id)}
                        >
                          Open service detail
                        </button>
                      </div>
                      <dl className="meta-grid">
                        <div>
                          <dt>Depends on</dt>
                          <dd>
                            {dependsOn.length === 0 ? (
                              <span className="impact-empty">No upstream dependencies</span>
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
                                  </button>
                                </span>
                              ))
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Affected downstream</dt>
                          <dd>
                            {affectedDownstream.length === 0 ? (
                              <span className="impact-empty">No downstream dependents</span>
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
                  <h3>Dependency edges</h3>
                  {state.graph.edges.length === 0 ? (
                    <p className="empty-inline">No dependency edges defined yet.</p>
                  ) : (
                    <div className="table-well">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th scope="col">Service</th>
                            <th scope="col">Depends on</th>
                            <th scope="col">Target status</th>
                            <th scope="col" className="num-col">
                              Action
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {state.graph.edges.map((edge) => {
                            const targetNode = positions.get(edge.dependsOnServiceId)?.node;
                            return (
                              <tr key={`${edge.serviceId}->${edge.dependsOnServiceId}`}>
                                <td>
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => onInspectService(edge.serviceId)}
                                  >
                                    {nameById.get(edge.serviceId) ?? edge.serviceId}
                                  </button>
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => onInspectService(edge.dependsOnServiceId)}
                                  >
                                    {nameById.get(edge.dependsOnServiceId) ??
                                      edge.dependsOnServiceId}
                                  </button>
                                </td>
                                <td>
                                  {targetNode !== undefined && (
                                    <StatusBadge status={targetNode.status} />
                                  )}
                                </td>
                                <td className="num-col">
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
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
