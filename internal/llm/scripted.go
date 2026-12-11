package llm

import (
	"context"
	"sync"
)

// ScriptedStep plays one model call in tests.
type ScriptedStep func(req StreamRequest) (StreamResult, error)

// ScriptedProvider replays steps in order and records the requests; past the
// last step it answers "Done.".
type ScriptedProvider struct {
	mu    sync.Mutex
	steps []ScriptedStep
	Reqs  []StreamRequest
}

func NewScriptedProvider(steps ...ScriptedStep) *ScriptedProvider {
	return &ScriptedProvider{steps: steps}
}

func (s *ScriptedProvider) StreamTurn(_ context.Context, req StreamRequest, cb StreamCallbacks) (StreamResult, error) {
	s.mu.Lock()
	s.Reqs = append(s.Reqs, req)
	var step ScriptedStep
	if len(s.Reqs) <= len(s.steps) {
		step = s.steps[len(s.Reqs)-1]
	}
	s.mu.Unlock()
	res := StreamResult{Text: "Done."}
	if step != nil {
		var err error
		if res, err = step(req); err != nil {
			return StreamResult{}, err
		}
	}
	if res.Thinking != "" && cb.OnThinkingDelta != nil {
		cb.OnThinkingDelta(res.Thinking)
	}
	if res.Text != "" && cb.OnTextDelta != nil {
		cb.OnTextDelta(res.Text)
	}
	return res, nil
}
