package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
	"github.com/gorilla/websocket"
)

type eventBetweenTailAndSubscribe struct {
	session.Store
	once sync.Once
}

func (s *eventBetweenTailAndSubscribe) LatestEventSeq(ctx context.Context, id string) (uint64, error) {
	seq, err := s.Store.LatestEventSeq(ctx, id)
	if err == nil {
		s.once.Do(func() { _, err = s.Store.AppendEvent(ctx, id, "turn", "text_delta", map[string]string{"text": "gap"}) })
	}
	return seq, err
}

func TestLiveOnlySubscriptionUsesRealCursorAndReplaysSetupGap(t *testing.T) {
	for _, gap := range []bool{false, true} {
		t.Run(map[bool]string{false: "normal", true: "concurrent_publish"}[gap], func(t *testing.T) {
			store, err := session.NewMemoryStore()
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			owner := tenant.Principal{OrgID: "org", UserID: "user", ExpUnix: time.Now().Add(time.Hour).Unix()}
			ctx := tenant.WithPrincipal(context.Background(), owner)
			meta, err := store.CreateSession(ctx, session.SessionMeta{OrgID: owner.OrgID, UserID: owner.UserID})
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 2; i++ {
				if _, err = store.AppendEvent(ctx, meta.SessionID, "turn", "text_delta", map[string]string{"text": "old"}); err != nil {
					t.Fatal(err)
				}
			}
			var events session.Store = store
			if gap {
				events = &eventBetweenTailAndSubscribe{Store: store}
			}
			auth := tenant.NewAuthenticator("subscription-test")
			token, err := auth.SignToken(owner)
			if err != nil {
				t.Fatal(err)
			}
			cp := NewAuthenticatedControlPlane(events, nil, nil, auth)
			srv := httptest.NewServer(http.HandlerFunc(cp.serveClientWS))
			defer srv.Close()
			header := http.Header{"Authorization": []string{"Bearer " + token}}
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), header)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			conn.SetReadDeadline(time.Now().Add(3 * time.Second))
			if err = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": "sub", "method": "session.subscribe", "params": map[string]any{"session_id": meta.SessionID, "after_seq": uint64(9007199254740991)}}); err != nil {
				t.Fatal(err)
			}
			var result struct {
				Replayed int    `json:"replayed"`
				LastSeq  uint64 `json:"last_seq"`
			}
			var replay []protocol.SessionEventParams
			for {
				var frame protocol.RawFrame
				if err = conn.ReadJSON(&frame); err != nil {
					t.Fatal(err)
				}
				if frame.Error != nil {
					t.Fatalf("subscribe error: %+v", frame.Error)
				}
				if frame.Method == "session.event" {
					var event protocol.SessionEventParams
					json.Unmarshal(frame.Params, &event)
					replay = append(replay, event)
					continue
				}
				if err = json.Unmarshal(frame.Result, &result); err != nil {
					t.Fatal(err)
				}
				break
			}
			wantReplayed, wantSeq := 0, uint64(2)
			if gap {
				wantReplayed, wantSeq = 1, 3
			}
			if result.Replayed != wantReplayed || result.LastSeq != wantSeq || len(replay) != wantReplayed {
				t.Fatalf("result=%+v replay=%+v", result, replay)
			}
			if gap && replay[0].Seq != 3 {
				t.Fatalf("wrong gap event: %+v", replay)
			}
			published, err := store.AppendEvent(ctx, meta.SessionID, "turn", "text_delta", map[string]string{"text": "live"})
			if err != nil {
				t.Fatal(err)
			}
			var frame protocol.RawFrame
			if err = conn.ReadJSON(&frame); err != nil {
				t.Fatal("live events stopped after MAX_SAFE_INTEGER subscribe: ", err)
			}
			var live protocol.SessionEventParams
			if err = json.Unmarshal(frame.Params, &live); err != nil {
				t.Fatal(err)
			}
			if live.Seq != published.Seq || live.Seq != wantSeq+1 {
				t.Fatalf("live=%+v, published=%+v", live, published)
			}
		})
	}
}
