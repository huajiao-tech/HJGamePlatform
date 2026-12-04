package web

import "embed"

//go:embed ui/* platform-client.js adapters/*
var Assets embed.FS
