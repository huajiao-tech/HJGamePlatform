package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"

	"billiards.local/server/internal/platform"
)

// Authorization writes use the same game lock and revision fence as the Store.
// Resource selection belongs to that transaction, not to the CLI adapter.
func putApplicationGame(ctx context.Context, store *platform.Store, input, actor string, output io.Writer) error {
	var request struct {
		AppID         string                 `json:"app_id"`
		GameID        string                 `json:"mg_id"`
		Platform      platform.Platform      `json:"platform"`
		Enabled       *bool                  `json:"enabled"`
		MinSDKVersion string                 `json:"min_sdk_version"`
		Revision      *uint64                `json:"revision"`
		Resource      *platform.GameResource `json:"resource,omitempty"`
	}
	if err := platform.ReadPrivate(input, &request); err != nil {
		return err
	}
	if request.Enabled == nil || request.Revision == nil {
		return errors.New("enabled and revision are required")
	}
	grant := platform.ApplicationGame{
		AppID: request.AppID, GameID: request.GameID, Platform: request.Platform,
		Enabled: *request.Enabled, MinSDKVersion: request.MinSDKVersion,
		Revision: *request.Revision, UpdatedBy: actor,
	}
	if request.Resource != nil {
		if request.Resource.Platform != request.Platform {
			return platform.Invalid
		}
		grant.Resource = *request.Resource
	}
	actual, err := store.PutApplicationGame(ctx, grant)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(map[string]any{
		"app_id": actual.AppID, "mg_id": actual.GameID, "platform": actual.Platform,
		"enabled": actual.Enabled, "min_sdk_version": actual.MinSDKVersion,
		"resource": actual.Resource, "revision": actual.Revision,
		"updated_ms": actual.UpdatedMS, "updated_by": actual.UpdatedBy,
	})
}
