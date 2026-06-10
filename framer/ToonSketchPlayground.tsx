import * as React from "react"
import { addPropertyControls, ControlType } from "framer"

/**
 * toon sketch playground — the full drawing/animation app, embedded.
 *
 * how to use in framer:
 * 1. in your framer project, open the assets panel → code → "create code file"
 * 2. replace the file's contents with this file, name it ToonSketchPlayground
 * 3. drag the component from assets onto your page and size it (it fills its frame)
 *
 * @framerSupportedLayoutWidth any
 * @framerSupportedLayoutHeight any
 * @framerIntrinsicWidth 1200
 * @framerIntrinsicHeight 700
 */
export default function ToonSketchPlayground(props) {
    const { url, radius, border } = props
    return (
        <iframe
            src={url}
            title="toon sketch playground"
            allow="clipboard-write"
            style={{
                width: "100%",
                height: "100%",
                display: "block",
                border: border ? "3px solid #E0603C" : "none",
                borderRadius: radius,
                background: "#FAFAF7",
            }}
        />
    )
}

ToonSketchPlayground.defaultProps = {
    url: "https://manandua.github.io/toon-sketch-playground/",
    radius: 0,
    border: false,
}

addPropertyControls(ToonSketchPlayground, {
    url: {
        type: ControlType.String,
        title: "app url",
        defaultValue: "https://manandua.github.io/toon-sketch-playground/",
    },
    radius: {
        type: ControlType.Number,
        title: "corner radius",
        min: 0,
        max: 60,
        defaultValue: 0,
    },
    border: {
        type: ControlType.Boolean,
        title: "orange border",
        defaultValue: false,
    },
})
