import * as React from "react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { toast } from "sonner";
import { ServiceIcon, ServicePicker } from "@/components/service-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ruleAdd, updateConfig, useConfig, type Config } from "@/lib/config";
import { useI18n } from "@/lib/i18n";
import { background } from "@/lib/runtime";
import { canListModels, listModels, testService, type TestResult } from "@/lib/service-test";
import {
  SERVICE_KEYS,
  TEMPLATES,
  describe,
  getSceneRouting,
  pickableServices,
  removeServiceFromRouting,
  templateLabel,
  getPath,
  managedServices,
  modelChoices,
  newServicePatch,
  selectServicePatch,
  serviceIcon,
  updateSceneRoutingPatch,
  type Field,
  type RouteScene,
  type RouteServiceStatus,
  type SceneRoutingConfig,
  type ServiceItem,
  type ServiceKey,
  type ServiceType,
} from "@/lib/services";
import { cn } from "@/lib/utils";
import { navigate } from "../App";
import { Card, NumberField, Page, Row } from "../kit";

export function ServicesPage({ sub }: { sub?: string }) {
  const config = useConfig();
  if (sub && config.translationServices?.[sub]) return <ServiceDetail id={sub} />;
  return <ServiceList />;
}

/* ---------- route health status ---------- */

function useRouteStatus() {
  const [status, setStatus] = React.useState<Record<string, RouteServiceStatus>>({});
  const refresh = React.useCallback(async () => {
    try {
      const data = await background<Record<string, RouteServiceStatus>>("owenRouteStatus");
      setStatus(data && typeof data === "object" ? data : {});
    } catch {
      /* background unavailable in isolated previews */
    }
  }, []);

  React.useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const reset = React.useCallback(
    async (service: string, name: string, msg: string) => {
      try {
        await background("owenRouteReset", { service });
        await refresh();
        toast.success(msg.replace("{name}", name));
      } catch {
        /* ignore */
      }
    },
    [refresh],
  );

  return { status, refresh, reset };
}

function formatCooldownTime(remainingMs: number, t: ReturnType<typeof useI18n>["t"]): string {
  const secs = Math.max(1, Math.ceil(remainingMs / 1000));
  if (secs < 90) return t("routing.cooldownSec", { n: secs });
  return t("routing.cooldownMin", { n: Math.max(1, Math.round(secs / 60)) });
}

/* ---------- list ---------- */

function ServiceList() {
  const config = useConfig();
  const { t, lang } = useI18n();
  const [adding, setAdding] = React.useState(false);
  const services = managedServices(config, lang);
  const routeHealth = useRouteStatus();

  return (
    <Page
      title={t("nav.services")}
      description={t("services.description")}
      actions={
        <Button onClick={() => setAdding(true)}>
          <PlusIcon />
          {t("services.add")}
        </Button>
      }
    >
      <Card title={t("services.scenes")} description={t("services.scenesHint")}>
        <SceneRow label={t("scene.page")} serviceKey="translationService" routeStatus={routeHealth.status} />
        <SceneRow label={t("scene.input")} serviceKey="inputTranslationService" routeStatus={routeHealth.status} />
        <SceneRow label={t("scene.hover")} serviceKey="mouseHoverTranslationService" routeStatus={routeHealth.status} />
        <SceneRow label={t("scene.subtitle")} serviceKey="subtitleTranslateService" routeStatus={routeHealth.status} />
        <SelectionSceneRow routeStatus={routeHealth.status} />
      </Card>

      <Card title={t("services.mine")} description={t("services.mineHint")}>
        {services.map((s) => (
          <ServiceRow
            key={s.id}
            item={s}
            isDefault={config.translationService === s.id}
            health={routeHealth.status[s.id]}
            onReset={() => void routeHealth.reset(s.id, s.name, t("routing.resetDone", { name: s.name }))}
          />
        ))}
      </Card>

      <AddServiceDialog open={adding} onOpenChange={setAdding} />
    </Page>
  );
}

function SceneRow({ label, serviceKey, routeStatus }: { label: string; serviceKey: ServiceKey; routeStatus: Record<string, RouteServiceStatus> }) {
  const config = useConfig();
  const isMain = serviceKey === "translationService";
  const rawChoice = config[serviceKey] || (isMain ? "bing" : "inherit");
  const effectivePrimary = rawChoice === "inherit" ? config.translationService || "bing" : rawChoice;
  const inheritsDefault = !isMain && (rawChoice === "inherit" || rawChoice === config.translationService);

  return (
    <div>
      <Row label={label}>
        <ServicePicker
          className="w-56"
          config={config}
          value={rawChoice}
          inherit={!isMain}
          onChange={(id) => updateConfig(selectServicePatch(serviceKey, id))}
          aria-label={label}
        />
      </Row>
      <SceneRoutingEditor
        scene={serviceKey}
        primaryId={effectivePrimary}
        inheritsDefault={inheritsDefault}
        routeStatus={routeStatus}
      />
    </div>
  );
}

function SelectionSceneRow({ routeStatus }: { routeStatus: Record<string, RouteServiceStatus> }) {
  const config = useConfig();
  const { t } = useI18n();
  const selected = config.generalRule?.selectionTranslation?.service || "";
  const effectivePrimary = selected || config.translationService || "bing";
  const inheritsDefault = !selected || selected === config.translationService;

  return (
    <div>
      <Row label={t("scene.selection")} description={t("scene.selectionHint")}>
        <ServicePicker
          className="w-56"
          config={config}
          value={selected}
          noneLabel={t("scene.selectionAuto")}
          filter={(s) => !!s.template?.ai}
          onChange={(id) => updateConfig(ruleAdd("selectionTranslation", { service: id || undefined }))}
          aria-label={t("scene.selection")}
        />
      </Row>
      <SceneRoutingEditor
        scene="selectionTranslation"
        primaryId={effectivePrimary}
        inheritsDefault={inheritsDefault}
        aiOnly
        routeStatus={routeStatus}
      />
    </div>
  );
}

function SceneRoutingEditor({
  scene,
  primaryId,
  inheritsDefault,
  aiOnly,
  routeStatus,
}: {
  scene: RouteScene;
  primaryId: string;
  inheritsDefault: boolean;
  aiOnly?: boolean;
  routeStatus: Record<string, RouteServiceStatus>;
}) {
  const config = useConfig();
  const { t, lang } = useI18n();
  const [open, setOpen] = React.useState(false);

  const routing = getSceneRouting(config, scene);
  const mainRouting = scene === "translationService" ? routing : getSceneRouting(config, "translationService");
  const usingInherited = scene !== "translationService" && routing.fallbacks.length === 0 && inheritsDefault && mainRouting.fallbacks.length > 0;
  const activeAssistCount = routing.fallbacks.filter((f) => f.assist).length;

  const commit = (next: SceneRoutingConfig) => void updateConfig(updateSceneRoutingPatch(scene, next));

  const candidates = pickableServices(config, [], lang).filter(
    (s) => s.id !== primaryId && !routing.fallbacks.some((f) => f.service === s.id) && (!aiOnly || !!s.template?.ai),
  );

  const addBackup = (id: string) => {
    if (!id) return;
    const item = describe(config, id, lang);
    // Default AI backups to parallel-assist only if overflow is already on and it's AI; otherwise safe failover-only.
    const defaultAssist = Boolean(routing.overflow.enabled && item.template?.ai);
    commit({
      ...routing,
      fallbacks: [...routing.fallbacks, { service: id, assist: defaultAssist }],
    });
  };

  const move = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= routing.fallbacks.length) return;
    const next = routing.fallbacks.slice();
    const [entry] = next.splice(idx, 1);
    next.splice(target, 0, entry);
    commit({ ...routing, fallbacks: next });
  };

  const toggleAssist = (idx: number) => {
    const next = routing.fallbacks.map((f, i) => (i === idx ? { ...f, assist: !f.assist } : f));
    commit({ ...routing, fallbacks: next });
  };

  const remove = (idx: number) => {
    const next = routing.fallbacks.filter((_, i) => i !== idx);
    commit({
      fallbacks: next,
      overflow: next.length === 0 ? { ...routing.overflow, enabled: false } : routing.overflow,
    });
  };

  return (
    <div className="-mt-2 pb-3.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        <GitBranchIcon className="size-3.5" />
        <span>{t("routing.toggle")}</span>
        {routing.fallbacks.length > 0 && (
          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
            {t("routing.summaryCount", { n: routing.fallbacks.length })}
          </Badge>
        )}
        {routing.fallbacks.length > 0 && routing.overflow.enabled && activeAssistCount > 0 && (
          <Badge variant="accent" className="h-5 px-1.5 text-[11px] font-normal">
            <ZapIcon className="size-3" />
            {t("routing.summaryOverflow")}
          </Badge>
        )}
        {usingInherited && (
          <span className="text-[11px] text-muted-foreground/80">
            · {t("routing.inherited", { n: mainRouting.fallbacks.length })}
          </span>
        )}
      </button>

      {open && (
        <div className="mt-2 rounded-lg border bg-muted/25 p-3">
          {routing.fallbacks.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {usingInherited ? t("routing.inheritedHint") : t("routing.empty")}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {routing.fallbacks.map((entry, idx) => {
                const item = describe(config, entry.service, lang);
                const model = item.template?.ai ? String(item.config.model || "") : "";
                const health = routeStatus[entry.service];
                const cooling = health?.state === "open" && health.remainingMs > 0;
                return (
                  <div key={entry.service} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-2">
                    <span className="w-5 shrink-0 font-mono text-[11px] text-muted-foreground">#{idx + 1}</span>
                    <ServiceIcon src={item.icon} className="size-5 rounded border bg-background p-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{item.name}</span>
                        {model && <span className="truncate font-mono text-[11px] text-muted-foreground">{model}</span>}
                        {cooling && (
                          <Badge variant="warning" className="h-4 px-1 text-[10px]" title={health.lastError}>
                            {t("routing.cooldown", { time: formatCooldownTime(health.remainingMs, t) })}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleAssist(idx)}
                      title={t("routing.roleHint")}
                      className={cn(
                        "inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors",
                        entry.assist
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {entry.assist && <ZapIcon className="size-3" />}
                      {entry.assist ? t("routing.roleAssist") : t("routing.roleFallback")}
                    </button>
                    <div className="flex items-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={idx === 0}
                        onClick={() => move(idx, -1)}
                        aria-label={t("routing.moveUp")}
                      >
                        <ArrowUpIcon className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={idx === routing.fallbacks.length - 1}
                        onClick={() => move(idx, 1)}
                        aria-label={t("routing.moveDown")}
                      >
                        <ArrowDownIcon className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6 text-muted-foreground hover:text-destructive"
                        onClick={() => remove(idx)}
                        aria-label={t("routing.remove")}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-2.5 flex items-center gap-2">
            {candidates.length > 0 ? (
              <Select key={`${scene}-${routing.fallbacks.length}`} value="" onValueChange={addBackup}>
                <SelectTrigger size="sm" className="w-60 bg-card" aria-label={t("routing.addPlaceholder")}>
                  <SelectValue placeholder={t("routing.addPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <ServiceIcon src={s.icon} />
                      <span className="truncate">{s.name}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="text-xs text-muted-foreground">{t("routing.noMoreServices")}</span>
            )}
          </div>

          {routing.fallbacks.length > 0 && (
            <div className="mt-3 flex flex-col gap-2.5 border-t pt-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-xs font-medium">{t("routing.overflow")}</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{t("routing.overflowHint")}</p>
                </div>
                <Switch
                  checked={routing.overflow.enabled}
                  onCheckedChange={(enabled) => {
                    // When turning overflow on for the first time with no assist routes yet,
                    // auto-mark the first AI backup (if any) as assist for instant convenience.
                    let nextFallbacks = routing.fallbacks;
                    if (enabled && !nextFallbacks.some((f) => f.assist)) {
                      const firstAi = nextFallbacks.findIndex((f) => !!describe(config, f.service, lang).template?.ai);
                      if (firstAi >= 0) {
                        nextFallbacks = nextFallbacks.map((f, i) => (i === firstAi ? { ...f, assist: true } : f));
                      }
                    }
                    commit({ fallbacks: nextFallbacks, overflow: { ...routing.overflow, enabled } });
                  }}
                  aria-label={t("routing.overflow")}
                />
              </div>

              {routing.overflow.enabled && (
                <>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs font-medium">{t("routing.threshold")}</div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{t("routing.thresholdHint")}</p>
                    </div>
                    <NumberField
                      value={routing.overflow.primaryConcurrency}
                      min={1}
                      max={20}
                      step={1}
                      onCommit={(v) =>
                        commit({
                          ...routing,
                          overflow: {
                            ...routing.overflow,
                            primaryConcurrency: Math.min(20, Math.max(1, Math.round(v ?? 4))),
                          },
                        })
                      }
                    />
                  </div>
                  {activeAssistCount === 0 && (
                    <p className="text-[11px] text-ochre">{t("routing.assistHintNoActive")}</p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ServiceRow({
  item,
  isDefault,
  health,
  onReset,
}: {
  item: ServiceItem;
  isDefault: boolean;
  health?: RouteServiceStatus;
  onReset: () => void;
}) {
  const { t, lang } = useI18n();
  const model = item.template?.ai ? String(item.config.model || "") : "";
  const cooling = health?.state === "open" && health.remainingMs > 0;
  return (
    <div className="group -mx-5 flex items-center gap-3 px-5 py-3 transition-colors hover:bg-muted/50">
      <a href={`#services/${encodeURIComponent(item.id)}`} className="flex min-w-0 flex-1 items-center gap-3">
        <ServiceIcon src={item.icon} className="size-8 rounded-md border bg-card p-1" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{item.name}</span>
            {isDefault && (
              <Badge variant="accent">
                <StarIcon />
                {t("services.default")}
              </Badge>
            )}
            {item.config.visible === false && <Badge variant="outline">{t("services.hidden")}</Badge>}
            {cooling && (
              <Badge variant="warning" title={health.lastError}>
                {t("routing.cooldown", { time: formatCooldownTime(health.remainingMs, t) })}
              </Badge>
            )}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {item.template?.builtin ? t("services.builtin") : item.custom ? templateLabel(item.template!, lang) : t("services.legacy")}
            {model && <span className="font-mono"> · {model}</span>}
          </div>
        </div>
      </a>
      {cooling && (
        <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={onReset}>
          <RotateCcwIcon className="size-3" />
          {t("routing.resetCooldown")}
        </Button>
      )}
      <a href={`#services/${encodeURIComponent(item.id)}`} className="inline-flex shrink-0 items-center gap-2">
        {item.ready ? (
          <span className="inline-flex items-center gap-1 text-xs text-jade">
            <CheckCircle2Icon className="size-3.5" />
            {t("services.ready")}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-ochre">
            <CircleAlertIcon className="size-3.5" />
            {t("service.needsSetup")}
          </span>
        )}
        <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </a>
    </div>
  );
}

function AddServiceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const config = useConfig();
  const { t, lang } = useI18n();
  const add = async (type: ServiceType) => {
    const { id, patch } = newServicePatch(config, type);
    await updateConfig(patch);
    onOpenChange(false);
    navigate("services", id);
  };
  const group = (ai: boolean) => TEMPLATES.filter((x) => x.ai === ai && !x.builtin);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("services.add")}</DialogTitle>
          <DialogDescription>{t("services.addHint")}</DialogDescription>
        </DialogHeader>
        {[true, false].map((ai) => (
          <div key={String(ai)} className="flex flex-col gap-2">
            <div className="text-xs font-medium text-muted-foreground">{ai ? t("services.groupAI") : t("services.groupMT")}</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {group(ai).map((tpl) => (
                <button
                  key={tpl.type}
                  type="button"
                  onClick={() => void add(tpl.type)}
                  className="flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:border-foreground/30 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <ServiceIcon src={serviceIcon(tpl.type)} className="size-6" />
                  <span className="min-w-0 truncate font-medium">{templateLabel(tpl, lang)}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  );
}

/* ---------- detail ---------- */

function useServiceSaver(id: string) {
  return React.useCallback(
    (path: string, value: unknown) =>
      updateConfig((raw: Config) => {
        const services: Config = { ...raw.translationServices };
        const entry: Config = structuredClone(services[id] || {});
        const keys = path.split(".");
        let node = entry;
        for (const k of keys.slice(0, -1)) node = node[k] = { ...(node[k] || {}) };
        const last = keys[keys.length - 1];
        if (value === undefined) delete node[last];
        else node[last] = value;
        services[id] = entry;
        return { ...raw, translationServices: services };
      }).then(() => {
        void background("owenRouteReset", { service: id }).catch(() => {});
      }),
    [id],
  );
}

function ServiceDetail({ id }: { id: string }) {
  const config = useConfig();
  const { t, lang } = useI18n();
  const item = describe(config, id, lang);
  const save = useServiceSaver(id);
  const raw: Config = config.rawUserConfig?.translationServices?.[id] || {};
  const [advanced, setAdvanced] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const fields = item.template?.fields || [];
  const basic = fields.filter((f) => !f.advanced);
  const extra = fields.filter((f) => f.advanced);
  const isDefault = config.translationService === id;

  return (
    <Page
      title={item.name}
      description={
        <a href="#services" className="inline-flex items-center gap-1 hover:text-foreground">
          <ArrowLeftIcon className="size-3.5" />
          {t("nav.services")}
        </a>
      }
      actions={
        <>
          {!isDefault && (
            <Button variant="outline" disabled={!item.ready} onClick={() => updateConfig(selectServicePatch("translationService", id))}>
              <StarIcon />
              {t("services.makeDefault")}
            </Button>
          )}
        </>
      }
    >
      <Card>
        <div className="flex items-center gap-4 py-4">
          <ServiceIcon src={item.icon} className="size-11 rounded-lg border bg-card p-1.5" />
          <div className="min-w-0 flex-1">
            <div className="text-sm text-muted-foreground">{item.template ? templateLabel(item.template, lang) : item.type}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {isDefault && (
                <Badge variant="accent">
                  <StarIcon />
                  {t("services.default")}
                </Badge>
              )}
              {item.ready ? <Badge variant="success">{t("services.ready")}</Badge> : <Badge variant="warning">{t("service.needsSetup")}</Badge>}
              {item.template?.ai && <Badge variant="outline">AI</Badge>}
            </div>
          </div>
          {item.template?.keyUrl && (
            <Button variant="ghost" size="sm" asChild>
              <a href={item.template.keyUrl} target="_blank" rel="noreferrer">
                {t("services.getKey")}
                <ExternalLinkIcon />
              </a>
            </Button>
          )}
        </div>
        {item.custom && (
          <Row label={t("field.name")}>
            <TextField value={item.config.name || ""} onCommit={(v) => save("name", v.trim() || undefined)} className="w-72" />
          </Row>
        )}
        {item.template?.builtin && <Row label={t("services.noSetup")} description={t("services.noSetupHint")} />}
        {basic.map((f) => (
          <FieldRow key={f.name} field={f} item={item} raw={raw} save={save} />
        ))}
        <Row label={t("services.visible")} description={t("services.visibleHint")}>
          <Switch checked={item.config.visible !== false} onCheckedChange={(v) => save("visible", v)} aria-label={t("services.visible")} />
        </Row>
      </Card>

      {!item.template?.builtin && <TestCard item={item} />}

      {extra.length > 0 && (
        <Card
          title={
            <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
              <ChevronRightIcon className={cn("size-4 transition-transform", advanced && "rotate-90")} />
              {t("services.advanced")}
            </button>
          }
          description={advanced ? t("services.advancedHint") : undefined}
          className={advanced ? undefined : "pb-3"}
        >
          {advanced && extra.map((f) => <FieldRow key={f.name} field={f} item={item} raw={raw} save={save} />)}
        </Card>
      )}

      {item.custom && (
        <Card>
          <Row label={t("services.delete")} description={t("services.deleteHint")}>
            <Button variant="outline" className="text-destructive" onClick={() => setDeleting(true)}>
              <Trash2Icon />
              {t("common.delete")}
            </Button>
          </Row>
        </Card>
      )}
      <DeleteDialog id={id} name={item.name} open={deleting} onOpenChange={setDeleting} />
    </Page>
  );
}

function FieldRow({ field, item, raw, save }: { field: Field; item: ServiceItem; raw: Config; save: (path: string, v: unknown) => Promise<void> }) {
  const config = useConfig();
  const { t } = useI18n();
  const value = getPath(item.config, field.name);
  const overridden = getPath(raw, field.name) !== undefined;
  const reset = field.kind === "textarea" && overridden && (
    <Button variant="ghost" size="sm" onClick={() => void save(field.name, undefined)}>
      <RotateCcwIcon />
      {t("common.reset")}
    </Button>
  );
  const hint = field.hint ? t(field.hint) : undefined;
  const label = (
    <>
      {t(field.label)}
      {field.required && <span className="ml-0.5 text-vermilion">*</span>}
    </>
  );

  switch (field.kind) {
    case "switch":
      return (
        <Row label={label} description={hint}>
          <Switch checked={!!value} onCheckedChange={(v) => void save(field.name, v)} aria-label={t(field.label)} />
        </Row>
      );
    case "select":
      return (
        <Row label={label} description={hint}>
          <Select value={String(value ?? field.options?.[0]?.value ?? "")} onValueChange={(v) => void save(field.name, v)}>
            <SelectTrigger className="w-48" aria-label={t(field.label)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {field.options?.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {t(o.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      );
    case "number":
      return (
        <Row label={label} description={hint}>
          <NumberField value={value == null || value === "" ? undefined : Number(value)} min={field.min} step={field.step} onCommit={(v) => save(field.name, v)} aria-label={t(field.label)} />
        </Row>
      );
    case "textarea":
      return (
        <Row label={label} description={hint} stack>
          <div className="flex w-full flex-col items-end gap-1">
            <TextField multiline value={String(value ?? "")} onCommit={(v) => save(field.name, v)} className="w-full" />
            {reset}
          </div>
        </Row>
      );
    case "model":
      return (
        <Row label={label} description={hint}>
          <ModelField item={item} value={String(value ?? "")} onCommit={(v) => save(field.name, v.trim() || undefined)} choices={modelChoices(config, item)} />
        </Row>
      );
    default:
      return (
        <Row label={label} description={hint}>
          <TextField
            value={String(value ?? "")}
            placeholder={field.placeholder}
            secret={field.kind === "password"}
            invalid={field.required && !value}
            onCommit={(v) => save(field.name, v.trim() || undefined)}
            className="w-72"
          />
        </Row>
      );
  }
}

function TextField({
  value,
  onCommit,
  placeholder,
  secret,
  multiline,
  invalid,
  className,
  list,
}: {
  value: string;
  onCommit: (v: string) => unknown;
  placeholder?: string;
  secret?: boolean;
  multiline?: boolean;
  invalid?: boolean;
  className?: string;
  list?: string;
}) {
  const { t } = useI18n();
  const [text, setText] = React.useState(value);
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => setText(value), [value]);
  const commit = () => text !== value && void onCommit(text);
  if (multiline)
    return <Textarea value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} rows={5} className={className} spellCheck={false} />;
  return (
    <div className={cn("relative", className)}>
      <Input
        type={secret && !shown ? "password" : "text"}
        value={text}
        list={list}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        className={cn("font-mono text-[13px]", secret && "pr-9")}
      />
      {secret && (
        <button
          type="button"
          aria-label={shown ? t("common.hide") : t("common.show")}
          onClick={() => setShown((v) => !v)}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-1 text-muted-foreground hover:text-foreground"
        >
          {shown ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
        </button>
      )}
    </div>
  );
}

function ModelField({ item, value, onCommit, choices }: { item: ServiceItem; value: string; onCommit: (v: string) => unknown; choices: string[] }) {
  const config = useConfig();
  const { t } = useI18n();
  const listId = React.useId();
  const [fetched, setFetched] = React.useState<string[]>([]);
  const [loading, setLoading] = React.useState(false);
  const all = [...new Set([...fetched, ...choices])];
  const fetchModels = async () => {
    setLoading(true);
    try {
      const list = await listModels(config, item.id);
      setFetched(list);
      toast.success(t("services.modelsLoaded", { n: list.length }));
    } catch (e) {
      toast.error(t("services.modelsFailed"), { description: (e as Error).message });
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="flex items-center gap-2">
      <TextField value={value} onCommit={onCommit} list={listId} className="w-60" />
      <datalist id={listId}>
        {all.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {canListModels(item.type) && (
        <Button variant="outline" size="icon" onClick={fetchModels} disabled={loading} aria-label={t("services.fetchModels")} title={t("services.fetchModels")}>
          {loading ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
        </Button>
      )}
    </div>
  );
}

function TestCard({ item }: { item: ServiceItem }) {
  const config = useConfig();
  const { t } = useI18n();
  const [result, setResult] = React.useState<TestResult | null>(null);
  const [running, setRunning] = React.useState(false);
  const run = async () => {
    setRunning(true);
    setResult(null);
    const r = await testService(config, item.id, config.targetLanguage || "zh-CN");
    setResult(r);
    setRunning(false);
    if (r.ok) {
      void background("owenRouteReset", { service: item.id }).catch(() => {});
      if (item.config.visible === undefined) {
        await updateConfig((raw: Config) => ({
          ...raw,
          translationServices: { ...raw.translationServices, [item.id]: { ...raw.translationServices?.[item.id], visible: true } },
        }));
      }
    }
  };
  return (
    <Card>
      <Row label={t("services.test")} description={t("services.testHint")}>
        <Button variant="outline" onClick={run} disabled={running || !item.ready}>
          {running ? <Loader2Icon className="animate-spin" /> : <ZapIcon />}
          {t("services.runTest")}
        </Button>
      </Row>
      {result && (
        <div className="py-4">
          <div
            role="status"
            className={cn("rounded-lg border px-4 py-3 text-sm", result.ok ? "border-jade/30 bg-jade/8" : "border-destructive/30 bg-destructive/8")}
          >
            <div className={cn("flex items-center gap-2 font-medium", result.ok ? "text-jade" : "text-destructive")}>
              {result.ok ? <CheckCircle2Icon className="size-4" /> : <CircleAlertIcon className="size-4" />}
              {result.ok ? t("services.testOk") : t("services.testFailed")}
              <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">{result.ms} ms</span>
            </div>
            {result.text && <p className="mt-1.5 font-mono text-[13px] break-words whitespace-pre-wrap text-foreground/90">{result.text}</p>}
          </div>
        </div>
      )}
    </Card>
  );
}

function DeleteDialog({ id, name, open, onOpenChange }: { id: string; name: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const config = useConfig();
  const { t } = useI18n();
  const remove = async () => {
    await updateConfig((raw: Config) => {
      const services = { ...raw.translationServices };
      delete services[id];
      const next: Config = { ...raw, translationServices: services };
      const users: Config = raw.userTranslationServices && !Array.isArray(raw.userTranslationServices) ? { ...raw.userTranslationServices } : {};
      for (const key of SERVICE_KEYS) {
        if (config[key] === id || users[key] === id) {
          next[key] = key === "translationService" ? "bing" : "inherit";
          users[key] = next[key];
        }
      }
      next.userTranslationServices = users;
      const seg = raw.generalRule?.["subtitleRule.add"];
      if (seg?.aiSegmentService === id) next.generalRule = { ...raw.generalRule, "subtitleRule.add": { ...seg, aiSegmentService: "" } };
      return removeServiceFromRouting(next, id);
    });
    onOpenChange(false);
    navigate("services");
    toast.success(t("services.deleted", { name }));
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("services.deleteTitle", { name })}</DialogTitle>
          <DialogDescription>{t("services.deleteConfirm")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t("common.cancel")}</Button>
          </DialogClose>
          <Button variant="destructive" onClick={remove}>
            {t("common.delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
