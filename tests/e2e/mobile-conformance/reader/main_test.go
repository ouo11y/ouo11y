package main

import (
	"strings"
	"testing"
)

func TestParseFrames(t *testing.T) {
	const (
		full  = `{"t":1,"type":"frame","reason":"timer","jpeg":"/9j/2Q=="}`
		patch = `{"t":2,"type":"patch","reason":"timer","patches":[{"x":0,"y":0,"w":1,"h":1,"jpeg":"/9j/2Q=="}]}`
		touch = `{"t":3,"type":"touch","x":1,"y":2,"phase":"began"}`
	)
	got, err := parseFrames([]byte(full+"\n"+touch+"\n"+patch+"\n"), true)
	if err != nil || len(got) != 2 || got[0] != (frame{1, "frame", "timer"}) || got[1] != (frame{2, "patch", "timer"}) {
		t.Fatalf("got %v, %v", got, err)
	}
	for body, want := range map[string]string{
		"not json":                      "not JSON",
		patch:                           "keyframe chunk starts with",
		`{"type":"frame"}`:              "without a JPEG",
		full + "\n{\"type\":\"patch\"}": "without patches",
	} {
		if _, err := parseFrames([]byte(body), true); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %q", body, err, want)
		}
	}
}
