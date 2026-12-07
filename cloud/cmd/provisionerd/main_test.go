package main

import "testing"

func TestNormalizeDockerCPUsAndMemory(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "", want: ""},
		{in: "2000m", want: "2"},
		{in: "500m", want: "0.5"},
		{in: "1500m", want: "1.5"},
		{in: "2", want: "2"},
		{in: "0.75", want: "0.75"},
		{in: "0m", wantErr: true},
		{in: "-1", wantErr: true},
		{in: "bogus", wantErr: true},
	}
	for _, tc := range cases {
		got, err := normalizeDockerCPUs(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("normalizeDockerCPUs(%q) expected error, got %q", tc.in, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("normalizeDockerCPUs(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}

	if got := normalizeDockerMemory("2Gi"); got != "2g" {
		t.Fatalf("normalizeDockerMemory(2Gi) = %q, want 2g", got)
	}
	if got := normalizeDockerMemory("512Mi"); got != "512m" {
		t.Fatalf("normalizeDockerMemory(512Mi) = %q, want 512m", got)
	}
}
