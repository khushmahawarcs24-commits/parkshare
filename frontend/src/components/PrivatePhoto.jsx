import { useEffect, useState } from "react";
import api from "../services/api";

export default function PrivatePhoto({ src, alt }) {
    const [preview,setPreview] = useState(null);
    const local = /^\/api\/parking\/images\/[a-f0-9-]+$/i.test(src);
    useEffect(() => {
        if (!local) return;
        const controller = new AbortController();
        let url;
        api.get(src.slice(4), {responseType:"blob",signal:controller.signal}).then(({data})=>{
            if (controller.signal.aborted) return;
            url = URL.createObjectURL(data);
            setPreview({src,url});
        }).catch(()=>{ if (!controller.signal.aborted) setPreview({src,error:true}); });
        return ()=>{controller.abort(); if(url) URL.revokeObjectURL(url);};
    },[src,local]);
    if (!local) return <img src={src} alt={alt} />;
    if (preview?.src !== src) return <span>Loading photo...</span>;
    return preview.error ? <span>Photo unavailable</span> : <img src={preview.url} alt={alt} />;
}
