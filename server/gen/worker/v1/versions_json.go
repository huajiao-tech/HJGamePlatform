package workerv1

import "google.golang.org/protobuf/encoding/protojson"

func (v *Versions) MarshalJSON() ([]byte, error) {
	return (protojson.MarshalOptions{EmitUnpopulated: true}).Marshal(v)
}
func (v *Versions) UnmarshalJSON(data []byte) error { return protojson.Unmarshal(data, v) }
