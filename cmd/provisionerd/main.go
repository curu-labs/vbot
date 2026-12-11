package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"github.com/curu-labs/vbot-controld/sandbox-provider/docker"
)

func main() {
	addr := flag.String("addr", ":8795", "HTTP listen address for provisionerd")
	token := flag.String("token", os.Getenv("PROVISIONER_TOKEN"), "Shared Bearer secret between controld and provisionerd")
	machinesDir := flag.String("machines-dir", os.Getenv("HOST_MACHINES_DIR"), "Host base directory storing persistent per-user /workspace volumes")
	defaultImage := flag.String("image", os.Getenv("VBOT_MACHINE_IMAGE"), "Default Docker image for persistent user Machines")
	dockerBin := flag.String("docker-bin", "docker", "Container CLI binary (docker or podman)")
	flag.Parse()

	if *machinesDir == "" {
		*machinesDir = filepath.Join(os.TempDir(), "vbot-machines")
	}
	if *defaultImage == "" {
		*defaultImage = "vbot-machine:latest"
	}

	srv := docker.NewServer(docker.ServerConfig{
		Token:        *token,
		MachinesDir:  *machinesDir,
		DefaultImage: *defaultImage,
		DockerBin:    *dockerBin,
	})

	log.Printf("[provisionerd] listening on %s (machines_dir=%s, image=%s)", *addr, *machinesDir, *defaultImage)
	if err := http.ListenAndServe(*addr, srv.Handler()); err != nil {
		log.Fatalf("provisionerd exited: %v", err)
	}
}
