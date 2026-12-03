import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Plus, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '@vcoder/ui/components/button';
import { cn } from '@vcoder/ui/lib/utils';
import type { CloudBotBridgeController } from '../cloudBotBridge.ts';
import type { BotSkillItem, BotSummary } from '../botClient.ts';

interface BotDetailSkillsSectionProps {
  bot: BotSummary;
  controller: CloudBotBridgeController;
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
}

export function BotDetailSkillsSection({
  bot,
  controller,
  onStatus,
  onError,
}: BotDetailSkillsSectionProps) {
  const [skills, setSkills] = useState<BotSkillItem[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  const loadSkills = useCallback(async () => {
    try {
      const res = await controller.callCloudRpc<{ skills: BotSkillItem[] }>('skills.list', {
        bot_id: bot.bot_id,
        include_body: true,
      });
      setSkills(Array.isArray(res?.skills) ? res.skills : []);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  }, [bot.bot_id, controller, onError]);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  const userSkills = skills.filter((s) => s.scope === 'user');
  const publicSkills = skills.filter((s) => s.scope === 'public');

  const resetEditor = () => {
    setEditingId(null);
    setName('');
    setDescription('');
    setBody('');
  };

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !description.trim() || !body.trim()) {
      onError('请填写技能名称（小写字母与连字符）、场景说明与 Markdown 正文');
      return;
    }
    setBusy(true);
    onError(null);
    try {
      await controller.callCloudRpc('skills.save', {
        ...(editingId ? { skill_id: editingId } : {}),
        name: name.trim(),
        description: description.trim(),
        body: body.trim(),
      });
      onStatus(editingId ? `已更新技能 ${name.trim()}` : `已新建自建云端技能 ${name.trim()}`);
      resetEditor();
      await loadSkills();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async (sk: BotSkillItem) => {
    setBusy(true);
    onError(null);
    try {
      await controller.callCloudRpc('skills.undo', {
        skill_id: sk.skill_id,
        expect_sha256: sk.sha256,
      });
      onStatus(`已撤销对「${sk.name}」的最近一次修改`);
      await loadSkills();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (sk: BotSkillItem) => {
    if (!window.confirm(`确定删除自建技能「${sk.name}」？`)) return;
    setBusy(true);
    onError(null);
    try {
      await controller.callCloudRpc('skills.delete', { skill_id: sk.skill_id });
      onStatus(`已删除技能 ${sk.name}`);
      if (editingId === sk.skill_id) resetEditor();
      await loadSkills();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Sparkles className="size-3.5 text-primary" />
            我的自建云端技能 ({userSkills.length})
          </h3>
          <span className="text-2xs text-muted-foreground">按需通过 skill_load 懒加载</span>
        </div>

        <form
          onSubmit={(e) => void handleSaveSkill(e)}
          className="space-y-2 rounded-xl border border-border bg-muted/20 p-3"
        >
          <div className="grid grid-cols-[1fr_1.4fr] gap-1.5">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="名称（如 weekly-report）"
              className="rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话说明何时调用该 SOP"
              className="rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
          </div>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            placeholder="Markdown SOP 正文（严禁填写密码或 Token）…"
            className="w-full rounded-md border border-border bg-background p-2 font-mono text-xs"
          />
          <div className="flex items-center justify-end gap-1.5">
            {editingId && (
              <Button type="button" size="sm" variant="ghost" onClick={resetEditor}>
                取消编辑
              </Button>
            )}
            <Button type="submit" size="sm" variant="default" disabled={busy}>
              {editingId ? <Save className="mr-1 size-3.5" /> : <Plus className="mr-1 size-3.5" />}
              {editingId ? '保存修改' : '新建自建技能'}
            </Button>
          </div>
        </form>

        {userSkills.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-3 text-center text-muted-foreground">
            暂无自建技能。你也可以在对话中让同事把跑通的流程调用 skill_save 沉淀为可复用 SOP。
          </p>
        ) : (
          <div className="space-y-1.5">
            {userSkills.map((sk) => {
              const expanded = expandedId === sk.skill_id;
              return (
                <div
                  key={sk.skill_id}
                  className="space-y-1.5 rounded-xl border border-border bg-background p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : sk.skill_id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {sk.name}
                      </span>
                      {sk.used_by_bot && (
                        <span className="rounded bg-primary/15 px-1.5 py-0.2 text-2xs text-primary">
                          本岗位常用
                        </span>
                      )}
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      {sk.can_undo && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUndo(sk)}
                          className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-2xs text-foreground hover:bg-accent"
                          title="基于 SHA-256 乐观锁回退上一版内容"
                        >
                          <RotateCcw className="size-2.5" /> 撤销
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(sk.skill_id);
                          setName(sk.name);
                          setDescription(sk.description);
                          setBody(sk.body ?? '');
                        }}
                        className="rounded px-1.5 py-0.5 text-2xs text-primary hover:bg-muted"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(sk)}
                        className="rounded p-1 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  </div>
                  <p className="m-0 text-2xs text-muted-foreground">{sk.description}</p>
                  {expanded && sk.body && (
                    <pre className="m-0 max-h-48 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-2xs whitespace-pre-wrap text-foreground">
                      {sk.body}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-2 border-t border-border pt-4">
        <div className="flex items-center justify-between">
          <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <BookOpen className="size-3.5 text-primary" />
            平台内置引导与元技能 ({publicSkills.length})
          </h3>
          <span className="text-2xs text-muted-foreground">点击展开阅读</span>
        </div>
        <div className="space-y-1.5">
          {publicSkills.map((sk) => {
            const expanded = expandedId === sk.skill_id;
            return (
              <div
                key={sk.skill_id}
                className={cn(
                  'rounded-lg border border-border bg-background p-2 transition-colors',
                  expanded && 'border-primary/40',
                )}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : sk.skill_id)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span className="font-mono text-xs font-medium text-foreground">{sk.name}</span>
                  <span className="truncate text-2xs text-muted-foreground">{sk.description}</span>
                </button>
                {expanded && sk.body && (
                  <pre className="mt-2 mb-0 max-h-48 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs whitespace-pre-wrap text-foreground">
                    {sk.body}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
