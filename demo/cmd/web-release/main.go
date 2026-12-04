package main

import (
	"encoding/json"
	"flag"
	"log"
	"os"

	"example.com/game-platform-demo/internal/demo"
)

func main() {
	source := flag.String("source", "", "Cocos export plus WASM/audio directory")
	out := flag.String("out", "", "immutable Web root")
	sha := flag.String("source-sha", "", "full source commit")
	origin := flag.String("origin", os.Getenv("DEMO_PUBLIC_ORIGIN"), "Demo HTTPS origin (or DEMO_PUBLIC_ORIGIN)")
	verify := flag.Bool("verify", false, "verify existing root only")
	standalone := flag.Bool("standalone", false, "record the TypeScript-only client build")
	gameID := flag.String("game-id", demo.GameID, "registered game ID of the Web export")
	archive := flag.String("archive", "", "reviewed uploaded ZIP to import")
	mapping := flag.String("mapping", "", "reviewed single WebRelease JSON")
	derive := flag.String("derive-spec", "", "reviewed build derivation from an already uploaded release")
	flag.Parse()
	if *derive != "" {
		raw, e := os.ReadFile(*derive)
		if e != nil {
			log.Fatal(e)
		}
		var spec struct {
			Target     demo.WebRelease `json:"web_release"`
			Derivation *struct {
				SourceID  string `json:"source_release_id"`
				SourceSHA string `json:"source_sha"`
				Retained  []struct {
					Release   demo.WebRelease `json:"release"`
					SourceSHA string          `json:"source_sha"`
				} `json:"retained_targets"`
			} `json:"web_derivation"`
		}
		if e = json.Unmarshal(raw, &spec); e != nil {
			log.Fatal(e)
		}
		if spec.Derivation != nil {
			if len(spec.Derivation.Retained) > 7 {
				log.Fatal("too many retained derivation targets")
			}
			for _, retained := range spec.Derivation.Retained {
				if e = demo.DeriveRelease(*out, spec.Derivation.SourceID, retained.SourceSHA, retained.Release); e != nil {
					log.Fatal(e)
				}
			}
			if e = demo.DeriveRelease(*out, spec.Derivation.SourceID, spec.Derivation.SourceSHA, spec.Target); e != nil {
				log.Fatal(e)
			}
		}
		if _, e = demo.ValidateReleases(*out); e != nil {
			log.Fatal(e)
		}
		return
	}
	if *archive != "" {
		raw, e := os.ReadFile(*mapping)
		if e != nil {
			log.Fatal(e)
		}
		var release demo.WebRelease
		if e = json.Unmarshal(raw, &release); e != nil {
			log.Fatal(e)
		}
		if e = demo.ImportRelease(*archive, *out, release); e != nil {
			log.Fatal(e)
		}
		json.NewEncoder(os.Stdout).Encode(release)
		return
	}
	if *verify {
		_, e := demo.ValidateReleases(*out)
		if e != nil {
			log.Fatal(e)
		}
		return
	}
	r, e := demo.BuildGameWebRelease(*source, *out, *sha, *origin, *standalone, *gameID)
	if e != nil {
		log.Fatal(e)
	}
	json.NewEncoder(os.Stdout).Encode(r)
}
