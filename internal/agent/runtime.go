package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/curu-labs/vbot-controld/internal/api"
	"github.com/curu-labs/vbot-controld/internal/llm"
)

// Config tunes the runtime; zero values take the defaults.
type Config struct {
	// LeaseMs is how long a loop lease lives without renewal.
	LeaseMs int64
	// ForegroundWait is how long a tool call may block the loop before it moves
	// to the background (design R2).
	ForegroundWait time.Duration
	// ToolTimeout bounds one runner tool call, foreground or background.
	ToolTimeout time.Duration
	// MaxStepsPerRun stops a run that keeps calling tools without sleeping.
	MaxStepsPerRun int
	// WindowFraction of the model's context window the stream may use.
	WindowFraction float64
	// DefaultContextWindow when the catalogue does not know the model (tokens).
	DefaultContextWindow int
	// NotesMaxChars bounds the notes page.
	NotesMaxChars int
	// SpillChars: tool output above this goes to a file on the computer.
	SpillChars int
	// MaxBotHops: consecutive bot-to-bot messages without a human.
	MaxBotHops int
	// MaxReminders pending per employee.
	MaxReminders int
	// ActionTTL expires unanswered approvals and questions.
	ActionTTL time.Duration
	Catalog   *llm.ModelCatalog
	// Owner identifies this process in loop leases.
	Owner string
}

func (c Config) withDefaults() Config {
	if c.LeaseMs <= 0 {
		c.LeaseMs = 60_000
	}
	if c.ForegroundWait <= 0 {
		c.ForegroundWait = 30 * time.Second
	}
	if c.ToolTimeout <= 0 {
		c.ToolTimeout = 30 * time.Minute
	}
	if c.MaxStepsPerRun <= 0 {
		c.MaxStepsPerRun = 60
	}
	if c.WindowFraction <= 0 {
		c.WindowFraction = 0.4
	}
	if c.DefaultContextWindow <= 0 {
		c.DefaultContextWindow = 200_000
	}
	if c.NotesMaxChars <= 0 {
		c.NotesMaxChars = 6000
	}
	if c.SpillChars <= 0 {
		c.SpillChars = 30_000
	}
	if c.MaxBotHops <= 0 {
		c.MaxBotHops = 6
	}
	if c.MaxReminders <= 0 {
		c.MaxReminders = 20
	}
	if c.ActionTTL <= 0 {
		c.ActionTTL = 7 * 24 * time.Hour
	}
	if c.Owner == "" {
		c.Owner = newID("pod_")
	}
	return c
}

// Runtime runs every employee's loop.
type Runtime struct {
	store   *Store
	host    Host
	runners RunnerClient
	cfg     Config

	mu      sync.Mutex
	running map[string]context.CancelFunc // session → cancel of the local loop
	tasks   map[string]context.CancelFunc // task handle → cancel of a local background call
	// failed holds sessions whose last run failed: due items wait until the
	// backoff ends or a new message arrives, instead of retrying at once.
	failed map[string]failure
}

type failure struct {
	count int
	until time.Time
}

// noteFailure backs a session off after a failed run (1m doubling, up to 30m)
// and returns the backoff.
func (r *Runtime) noteFailure(sessionID string) time.Duration {
	r.mu.Lock()
	defer r.mu.Unlock()
	f := r.failed[sessionID]
	f.count++
	d := min(time.Minute<<min(f.count-1, 5), 30*time.Minute)
	f.until = time.Now().Add(d)
	r.failed[sessionID] = f
	return d
}

func (r *Runtime) clearFailure(sessionID string) {
	r.mu.Lock()
	delete(r.failed, sessionID)
	r.mu.Unlock()
}

func (r *Runtime) backingOff(sessionID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, ok := r.failed[sessionID]
	return ok && time.Now().Before(f.until)
}

func New(store *Store, host Host, runners RunnerClient, cfg Config) *Runtime {
	return &Runtime{
		store:   store,
		host:    host,
		runners: runners,
		cfg:     cfg.withDefaults(),
		running: map[string]context.CancelFunc{},
		tasks:   map[string]context.CancelFunc{},
		failed:  map[string]failure{},
	}
}

func (r *Runtime) Store() *Store { return r.store }

// SetHost wires the host after construction (the host usually owns the runtime).
func (r *Runtime) SetHost(h Host) { r.host = h }

// Deliver puts an item in a session's inbox and wakes its loop. Messages are
// also recorded in the chat log and shown to clients at once.
func (r *Runtime) Deliver(ctx context.Context, it InboxItem) (InboxItem, error) {
	if it.Kind == "" {
		it.Kind = KindMessage
	}
	it, ok, err := r.store.Enqueue(ctx, it)
	if err != nil || !ok {
		return it, err
	}
	if it.Kind == KindMessage {
		msg, _ := r.store.AppendMessage(ctx, ChatMessage{
			ID: MessageIDOf(it.ID), SessionID: it.SessionID, Direction: "in", Peer: it.Sender, PeerName: it.SenderName,
			Text: it.Text, Attachments: it.messageData().Attachments, CreatedAtMs: it.CreatedAtMs,
		})
		_, _ = r.store.AppendEvent(ctx, it.SessionID, "", api.EventMessage, msg.Event(it.ID))
	}
	if it.DeliverAtMs <= nowMs() {
		if it.Kind == KindMessage {
			// New input gets a fresh attempt even after a failed run.
			r.clearFailure(it.SessionID)
		}
		r.Wake(it.SessionID)
	}
	return it, nil
}

// Wake starts the session's loop on this process unless one runs somewhere.
func (r *Runtime) Wake(sessionID string) {
	go r.tryRun(sessionID)
}

func (r *Runtime) tryRun(sessionID string) {
	for {
		r.mu.Lock()
		if _, busy := r.running[sessionID]; busy {
			r.mu.Unlock()
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		r.running[sessionID] = cancel
		r.mu.Unlock()

		ok, err := r.store.TryAcquire(ctx, sessionID, r.cfg.Owner, r.cfg.LeaseMs)
		if err == nil && ok {
			r.run(ctx, cancel, sessionID)
			_ = r.store.Release(context.Background(), sessionID, r.cfg.Owner)
		}
		cancel()
		r.mu.Lock()
		delete(r.running, sessionID)
		r.mu.Unlock()
		// A message may have arrived after the last step and before release.
		if !ok || r.backingOff(sessionID) || !r.store.HasDue(context.Background(), sessionID, nowMs()) {
			return
		}
	}
}

// Running reports whether the session's loop runs on this process.
func (r *Runtime) Running(sessionID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.running[sessionID]
	return ok
}

// Cancel stops the session's current run (the inbox is kept).
func (r *Runtime) Cancel(ctx context.Context, sessionID string) bool {
	r.mu.Lock()
	cancel, local := r.running[sessionID]
	r.mu.Unlock()
	if local {
		cancel()
		return true
	}
	ok, _ := r.store.RequestCancel(ctx, sessionID)
	return ok
}

// Tick wakes sessions with due items, polls remote tasks, reaps lost background
// calls and expires stale actions. Call it periodically on every process.
func (r *Runtime) Tick(ctx context.Context, now time.Time) {
	if ids, err := r.store.DueSessions(ctx, now.UnixMilli(), 200); err == nil {
		for _, id := range ids {
			if r.backingOff(id) {
				continue
			}
			r.Wake(id)
		}
	}
	r.pollTasks(ctx, now)
	r.expireActions(ctx, now)
}

func (r *Runtime) pollTasks(ctx context.Context, now time.Time) {
	tasks, err := r.store.RunningTasks(ctx, 200)
	if err != nil {
		return
	}
	for _, t := range tasks {
		if t.Kind == api.TaskRunnerTool {
			r.mu.Lock()
			_, local := r.tasks[t.Handle]
			r.mu.Unlock()
			grace := t.TimeoutMs + 5*60_000
			if !local && now.UnixMilli()-t.StartedAtMs > grace {
				r.finishTask(ctx, t, taskUnknown, "后台任务的执行进程已丢失，结果未知；如有需要请检查电脑上的状态后重试。")
			}
			continue
		}
		sess, err := r.store.GetSession(ctx, t.SessionID)
		if err != nil {
			_, _ = r.store.FinishTask(ctx, t.Handle, taskUnknown, "session gone")
			continue
		}
		pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		done, failed, summary, err := r.host.PollTask(pctx, sess, t)
		cancel()
		switch {
		case err != nil:
			if t.TimeoutMs > 0 && now.UnixMilli()-t.StartedAtMs > t.TimeoutMs {
				r.finishTask(ctx, t, taskUnknown, "多次查询失败，任务状态未知："+err.Error())
			}
		case done && failed:
			r.finishTask(ctx, t, taskFailed, summary)
		case done:
			r.finishTask(ctx, t, taskDone, summary)
		}
	}
}

// finishTask records a final state and tells the employee.
func (r *Runtime) finishTask(ctx context.Context, t Task, status, result string) {
	ok, err := r.store.FinishTask(ctx, t.Handle, status, result)
	if err != nil || !ok {
		return
	}
	label := taskLabel(status)
	r.emit(t.SessionID, "", api.EventTaskFinished, api.TaskFinished{Handle: t.Handle, Kind: t.Kind, Title: t.Title, Status: status})
	_, _ = r.Deliver(ctx, InboxItem{
		SessionID: t.SessionID,
		Kind:      KindTaskDone,
		Sender:    senderSystem,
		Text:      fmt.Sprintf("后台任务 %s（%s）%s。\n%s", t.Handle, t.Title, label, result),
		DedupeKey: "task:" + t.Handle,
	})
}

// TrackRemoteTask records a job running elsewhere (e.g. a VCoder task); Tick
// polls it through Host.PollTask and reports completion to the inbox.
func (r *Runtime) TrackRemoteTask(ctx context.Context, sessionID, kind, remoteID, title string, timeout time.Duration) (Task, error) {
	t, err := r.store.CreateTask(ctx, Task{SessionID: sessionID, Kind: kind, RemoteID: remoteID, Title: title, TimeoutMs: timeout.Milliseconds()})
	if err == nil {
		r.emit(sessionID, "", api.EventTaskStarted, api.TaskStarted{Handle: t.Handle, Kind: t.Kind, Title: t.Title, RemoteID: t.RemoteID})
	}
	return t, err
}

// CompleteRemoteTask reports a remote job's end pushed by a webhook.
func (r *Runtime) CompleteRemoteTask(ctx context.Context, kind, remoteID string, failed bool, summary string) {
	tasks, err := r.store.RunningTasks(ctx, 500)
	if err != nil {
		return
	}
	for _, t := range tasks {
		if t.Kind == kind && t.RemoteID == remoteID {
			status := taskDone
			if failed {
				status = taskFailed
			}
			r.finishTask(ctx, t, status, summary)
		}
	}
}

func (r *Runtime) expireActions(ctx context.Context, now time.Time) {
	stale, err := r.store.StaleActions(ctx, now.Add(-r.cfg.ActionTTL).UnixMilli())
	if err != nil {
		return
	}
	for _, a := range stale {
		if r.store.DecideAction(ctx, a.ActionID, statusExpired) != nil {
			continue
		}
		r.emitResolved(ctx, a, statusExpired, nil, api.ViaSystem)
		_, _ = r.Deliver(ctx, InboxItem{SessionID: a.SessionID, Kind: KindActionResult, Sender: senderSystem,
			Text: fmt.Sprintf("你发起的 %s（%s）长时间无人处理，已过期，未执行。", a.ToolName, a.ActionID)})
	}
}

// emitResolved tells clients a pending action left the pending state.
// decision is an approval decision (allow_once, deny…), "answered", "released"
// or "expired".
func (r *Runtime) emitResolved(ctx context.Context, a Action, decision string, answers map[string]string, via string) {
	switch a.Kind {
	case ActionQuestion:
		r.emit(a.SessionID, a.RunID, api.EventQuestionAnswered, api.QuestionAnswered{ActionID: a.ActionID, ToolCallID: a.ToolCallID, Answers: answers, Decision: decision, Via: via})
	case ActionTakeover:
		botID := ""
		if s, err := r.store.GetSession(ctx, a.SessionID); err == nil {
			botID = s.BotID
		}
		r.emit(a.SessionID, a.RunID, api.EventTakeoverResolved, api.TakeoverResolved{ActionID: a.ActionID, ToolCallID: a.ToolCallID, BotID: botID, Decision: decision, Via: via})
	default:
		r.emit(a.SessionID, a.RunID, api.EventApprovalResolved, api.ApprovalResolved{ActionID: a.ActionID, ToolCallID: a.ToolCallID, Decision: decision, Via: via})
	}
}

// Decision answers a pending action.
type Decision struct {
	Allow    bool
	Feedback string
	// Args replaces the frozen arguments (an approval edited by the user).
	Args    json.RawMessage
	Answers map[string]string
	// Via names where the user answered (desktop, feishu…), for the event.
	Via string
	// Decision is the approval decision reported to clients (allow_once,
	// allow_with_patch, allow_always); empty means allow_once or deny by Allow.
	Decision string
}

// RespondAction decides a pending action. An allowed call runs now with its
// frozen arguments; the outcome reaches the employee as an inbox message.
func (r *Runtime) RespondAction(ctx context.Context, actionID string, d Decision) (Action, error) {
	a, err := r.store.GetAction(ctx, actionID)
	if err != nil {
		return a, err
	}
	status := statusDenied
	switch {
	case a.Kind == ActionQuestion:
		status = statusAnswered
	case d.Allow:
		status = statusApproved
	}
	if err := r.store.DecideAction(ctx, a.ActionID, status); err != nil {
		return a, err
	}
	a.Status = status
	decision := api.DecisionDeny
	switch {
	case a.Kind == ActionQuestion:
		decision = statusAnswered
	case a.Kind == ActionTakeover && d.Allow:
		decision = "released"
	case d.Allow && d.Decision != "":
		decision = d.Decision
	case d.Allow:
		decision = api.DecisionAllowOnce
	}
	r.emitResolved(ctx, a, decision, d.Answers, d.Via)
	switch {
	case a.Kind == ActionQuestion:
		var b strings.Builder
		b.WriteString("用户回答了你的问题（" + a.ActionID + "）：")
		for q, ans := range d.Answers {
			b.WriteString("\n- " + q + " → " + ans)
		}
		_, err = r.Deliver(ctx, InboxItem{SessionID: a.SessionID, Kind: KindActionResult, Sender: SenderUser, SenderName: defaultUserDisplay, Text: b.String()})
	case !d.Allow:
		text := fmt.Sprintf("用户拒绝了 %s（%s），未执行。", a.ToolName, a.ActionID)
		if strings.TrimSpace(d.Feedback) != "" {
			text += "\n用户说明：" + d.Feedback
		}
		_, err = r.Deliver(ctx, InboxItem{SessionID: a.SessionID, Kind: KindActionResult, Sender: SenderUser, SenderName: defaultUserDisplay, Text: text})
	default:
		if len(d.Args) > 0 {
			a.Arguments = d.Args
		}
		go r.runApproved(a, d.Feedback)
	}
	return a, err
}

func (r *Runtime) runApproved(a Action, feedback string) {
	ctx := context.Background()
	sess, err := r.store.GetSession(ctx, a.SessionID)
	if err != nil {
		return
	}
	text := ""
	emp, err := r.host.Employee(ctx, sess)
	var res Result
	if err != nil {
		res = Result{Output: "无法执行：" + err.Error(), IsError: true}
	} else {
		call := Call{Session: sess, ID: a.ToolCallID, Name: a.ToolName, Args: a.Arguments}
		res = r.execute(ctx, sess, emp, "", call, r.cfg.ToolTimeout)
	}
	status := "成功"
	if res.IsError {
		status = "失败"
	}
	text = fmt.Sprintf("用户批准了 %s（%s），系统已执行，结果%s：\n%s", a.ToolName, a.ActionID, status, res.Output)
	if strings.TrimSpace(feedback) != "" {
		text += "\n用户附言：" + feedback
	}
	_, _ = r.Deliver(ctx, InboxItem{SessionID: a.SessionID, Kind: KindActionResult, Sender: SenderUser, SenderName: defaultUserDisplay, Text: text, Taint: res.Taint})
}

// ResolvePendingTool approves the session's pending actions for toolName whose
// arguments contain match (e.g. an app connected out of band).
func (r *Runtime) ResolvePendingTool(ctx context.Context, sessionID, toolName, match string, d Decision) int {
	acts, err := r.store.PendingActions(ctx, sessionID)
	if err != nil {
		return 0
	}
	n := 0
	for _, a := range acts {
		if a.ToolName != toolName || match != "" && !strings.Contains(string(a.Arguments), match) {
			continue
		}
		if _, err := r.RespondAction(ctx, a.ActionID, d); err == nil {
			n++
		}
	}
	return n
}

func (r *Runtime) emit(sessionID, runID, kind string, payload any) {
	if _, err := r.store.AppendEvent(context.Background(), sessionID, runID, kind, payload); err != nil {
		log.Printf("agent: event %s for %s: %v", kind, sessionID, err)
	}
}

func (r *Runtime) contextWindow(model string) int {
	if m, ok := r.cfg.Catalog.Lookup(model); ok && m.ContextWindow > 0 {
		return m.ContextWindow
	}
	return r.cfg.DefaultContextWindow
}

// maxOutput is the model's output budget from the catalogue (0: the provider default).
func (r *Runtime) maxOutput(model string) int {
	if m, ok := r.cfg.Catalog.Lookup(model); ok {
		return m.MaxOutputTokens
	}
	return 0
}

// activity sends the one-line progress for clients (transient).
func (r *Runtime) activity(sessionID, runID, step string, phase api.ActivityPhase) {
	r.emit(sessionID, runID, api.EventActivity, api.Activity{TurnID: runID, Step: step, Phase: phase})
}

// MessageIDOf is the chat message id of an incoming inbox message.
func MessageIDOf(inboxID string) string { return "m_" + inboxID }
