# Photos

For “show gallery” or “start the slideshow”, discover the display capability and call `show_view` with `{"name":"gallery"}`. The Gallery view rotates photos from the Faceplate album. Use the photo tools when the request names a particular photo or asks to search an album.

Use photos_status/albums/recent/search for configured Immich account access; semantic=true searches image content, otherwise filename. photos_show puts an explicit selection on the household faceplate and caches a JPEG there. No upload, deletion, sharing or account management is available. Only show photos when the user requests the shared display.
