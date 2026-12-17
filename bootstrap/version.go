package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

func versionReport(plugin string) string {
	dir := os.Getenv("NEXO_PROJECT_ROOT")
	if dir == "" {
		dir = os.Getenv("CLAUDE_PROJECT_DIR")
	}
	if dir == "" {
		dir, _ = os.Getwd()
	}
	return fmt.Sprintf("Nexo plugin   %s\nBoard server  %s", plugin, boardVersion(dir))
}

func readVersionMetadata(file string, target any) bool {
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1024*1024 {
		return false
	}
	data, err := os.ReadFile(file)
	return err == nil && json.Unmarshal(data, target) == nil
}

// A registered worktree shares its coordinator even when it has a tracked manifest.
func versionRoot(dir string) string {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return ""
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return ""
	}
	nearest := ""
	for {
		if nearest == "" {
			if info, err := os.Stat(filepath.Join(dir, ".nexo", "project.json")); err == nil && info.Mode().IsRegular() {
				nearest = dir
			}
		}
		if gitDir := projectGitDir(dir); gitDir != "" {
			file := filepath.Join(gitDir, "nexo-coordinator.json")
			if _, err := os.Lstat(file); !os.IsNotExist(err) {
				var link struct {
					Schema          int
					Root, ProjectID string
				}
				var project struct{ ID string }
				if !readVersionMetadata(file, &link) || link.Schema != 1 || !filepath.IsAbs(link.Root) || link.ProjectID == "" ||
					!readVersionMetadata(filepath.Join(link.Root, ".nexo", "project.json"), &project) || link.ProjectID != project.ID {
					return ""
				}
				return link.Root
			}
			break
		}
		if filepath.Dir(dir) == dir {
			break
		}
		dir = filepath.Dir(dir)
	}
	return nearest
}

var releaseVersion = regexp.MustCompile("^[0-9]+[.][0-9]+[.][0-9]+([-+][A-Za-z0-9.+-]+)?$")

func boardVersion(dir string) string {
	root := versionRoot(dir)
	if root == "" {
		return "offline"
	}
	var registry struct {
		Root, Instance string
		Version, Port  int
	}
	if !readVersionMetadata(filepath.Join(root, ".nexo", "local", "server.json"), &registry) ||
		registry.Version != 1 || registry.Instance == "" || registry.Port < 1 || registry.Port > 65535 {
		return "offline"
	}
	expected, actual := filepath.Clean(root), filepath.Clean(registry.Root)
	if actual != expected && !(runtime.GOOS == "windows" && strings.EqualFold(expected, actual)) {
		return "offline"
	}

	// Probe loopback directly. Never forward credentials or follow a redirect.
	client := http.Client{
		Timeout:       time.Second,
		Transport:     &http.Transport{DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 8192},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", registry.Port))
	if err != nil {
		return "offline"
	}
	defer res.Body.Close()
	var health struct{ Instance, Version string }
	data, err := io.ReadAll(io.LimitReader(res.Body, 4097))
	if res.StatusCode != http.StatusOK || err != nil || len(data) > 4096 || json.Unmarshal(data, &health) != nil ||
		health.Instance != registry.Instance || len(health.Version) > 96 || !releaseVersion.MatchString(health.Version) {
		return "offline"
	}
	return health.Version
}
