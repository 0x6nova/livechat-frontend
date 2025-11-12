import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, FlatList } from "react-native";
import io, { Socket } from "socket.io-client";

const BASE = "http://95.216.38.47:3001";
type Msg = {
    id?: string;
    clientId: string;
    text: string;
    sender: string;
    ts: number;
    status?: "sending" | "sent";
};

const UID_ME = "1";
const UID_YOU = "2";

export default function ChatScreen() {
    const [messages, setMessages] = useState<Msg[]>([]);
    const [text, setText] = useState("");
    const [partnerTyping, setPartnerTyping] = useState(false);
    const socketRef = useRef<Socket | null>(null);
    const lastSeenRef = useRef<number>(0);
    const [peerReadTs, setPeerReadTs] = useState(0); // 相手の既読境界
    const [status, setStatus] = useState<"online" | "offline">("offline");
    const [lastSeen, setLastSeen] = useState<number | null>(null);
    const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const readThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [serverOffset, setServerOffset] = useState(0);
    const endpoint = useMemo(() => "http://95.216.38.47:3001", []);
    const NOW = () => Date.now() + serverOffset;
    const authRef = useRef<Socket | null>(null);

    useEffect(() => {
        const auth = io(`${BASE}/auth`, { transports: ["websocket"] });
        authRef.current = auth;

        auth.on("connect", () => {
            // optionally pass a deviceId to help you re-associate the same guest later
            auth.emit("auth:send-token", { userId: UID_ME });
        });

        auth.on("auth:token", ({ token, uid }) => {
            auth.disconnect();
            console.log(token, "-----------------------------------------");
            const s = io(endpoint, { transports: ["websocket"], auth: { token } });
            socketRef.current = s;
            // サーバー時刻オフセット取得
            s.emit("getServerTime", null, (serverTime: number) => {
                const offset = serverTime - Date.now();
                setServerOffset(offset);
                console.log("⏰ Server offset:", offset, "ms");
            });

            s.on("connect", () => {
                s.emit("join", { uid: UID_ME, peerUid: UID_YOU });
            });

            // オンライン/最終ログイン
            s.on("status", ({ uid, status, lastSeen }) => {
                console.log("status", uid, status, UID_YOU);
                if (uid === UID_YOU) {
                    setStatus(status);
                    if (lastSeen) setLastSeen(lastSeen);
                }
            });

            // 初期履歴
            s.on("history", (history: Msg[]) => {
                setMessages(history.sort((a, b) => a.ts - b.ts));
            });

            // 新着メッセージ
            s.on("message", (msg: Msg) => {
                setMessages((prev) => [...prev, { ...msg, status: "sent" }]);
            });

            // 送信ACK（送信中→送信済）
            s.on("sent", ({ clientId, serverId, ts }) => {
                setMessages((prev) =>
                    prev.map((m) => (m.clientId === clientId ? { ...m, id: serverId, ts, status: "sent" } : m))
                );
            });

            // 相手の既読境界を受信 🟩
            s.on("peerRead", ({ uid, lastReadTs }) => {
                console.log("peerRead", uid, lastReadTs);
                if (uid === UID_YOU) setPeerReadTs(lastReadTs || 0);
            });

            // 入力中表示
            s.on("typing", ({ uid, isTyping }) => {
                if (uid !== UID_ME) setPartnerTyping(isTyping);
            });

            s.io.on("reconnect", () => {
                s.emit("join", { uid: UID_ME, peerUid: UID_YOU });
                sendRead(NOW());
            });

            s.on("disconnect", () => setStatus("offline"));

            return () => { s.disconnect(); }
        });

        auth.on("auth:error", (e) => {
            console.error("guest token failed", e);
        });
        return () => {
            try { authRef.current?.disconnect(); } catch { }
            try { socketRef.current?.disconnect(); } catch { }
            authRef.current = null;
            socketRef.current = null;
        };

    }, [endpoint, serverOffset]);

    const sendRead = (ts: number) => {
        socketRef.current?.emit("read", { lastSeenTs: ts });
        lastSeenRef.current = ts;
    };

    // 初回表示時に既読を送る 🟩
    useEffect(() => {
        const ts = NOW();
        sendRead(ts);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const isMine = (m: Msg) => m.sender === UID_ME;
    const isReadByPeer = (m: Msg) => isMine(m) && m.ts <= peerReadTs; // 🟩 既読境界で判定

    const send = () => {
        const trimmed = text.trim();
        if (!trimmed) return;

        const clientId = `c_${Math.random().toString(36).slice(2, 10)}`;

        // 楽観表示（時刻はサーバー基準NOW）🟩
        const optimistic: Msg = {
            clientId,
            text: trimmed,
            sender: UID_ME,
            ts: NOW(),
            status: "sending",
        };
        setMessages((prev) => [...prev, optimistic]);

        // 実送信（サーバー側でts付与でもOK）
        console.log("send", socketRef.current);
        socketRef.current?.emit("send", { clientId, text: trimmed });
        setText("");

        // 自分は「送った時点まで読んだ」として既読境界をサーバーへ 🟩
        sendRead(NOW());
    };

    // 入力中通知（スロットリング）
    const onChange = (t: string) => {
        setText(t);
        socketRef.current?.emit("typing", { isTyping: true });
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
            socketRef.current?.emit("typing", { isTyping: false });
        }, 1200);
    };

    // スクロール末尾到達で既読送信 🟩
    const onReachedEnd = () => {
        if (readThrottleRef.current) return;
        readThrottleRef.current = setTimeout(() => {
            readThrottleRef.current && clearTimeout(readThrottleRef.current);
            readThrottleRef.current = null;
        }, 600);
        sendRead(NOW());
    };

    const renderStatus = () => {
        if (status === "online") return <Text style={styles.online}>🟢 オンライン</Text>;
        if (lastSeen) {
            const minsAgo = Math.floor((Date.now() - lastSeen + serverOffset) / 60000);
            return <Text style={styles.offline}>⚫️ 最終ログイン: {minsAgo}分前</Text>;
        }
        return <Text style={styles.offline}>⚫️ オフライン</Text>;
    };

    const renderItem = ({ item }: { item: Msg }) => {
        const mine = isMine(item);

        // 既読マーク：…（sending） / ✓（sent） / ✓✓（peerRead）🟩
        const readMark = mine
            ? item.status === "sending"
                ? " …"
                : isReadByPeer(item)
                    ? " ✓✓"
                    : " ✓"
            : "";
        console.log(readMark)
        return (
            <View style={[styles.bubble, mine ? styles.me : styles.you]}>
                <Text style={styles.msgText}>{item.text}</Text>
                <Text style={styles.meta}>
                    {new Date(item.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    {readMark}
                </Text>
            </View>
        );
    };

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.name}>相手の名前</Text>
                {renderStatus()}
                {/* <Text>
                    {peerReadTs}
                    サーバー時間:{" "}
                    {new Date(NOW()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </Text> */}
            </View>
            <FlatList
                data={messages}
                keyExtractor={(m) => m.clientId + (m.id ?? "")}
                renderItem={renderItem}
                contentContainerStyle={{ padding: 12 }}
                onEndReachedThreshold={0.1}
                onEndReached={onReachedEnd}
            />

            {partnerTyping && <Text style={styles.typing}>相手が入力中…</Text>}

            <View style={styles.inputBar}>
                <TextInput
                    value={text}
                    onChangeText={onChange}
                    placeholder="メッセージを送る…"
                    style={styles.input}
                    onFocus={() => sendRead(NOW())} // 🟩 入力フォーカスでも既読送信
                />
                <TouchableOpacity onPress={send} style={styles.sendBtn} disabled={!text.trim()}>
                    <Text style={{ color: "white", fontWeight: "600" }}>送信</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const PINK = "#fff0f5";
const ROSE = "#ff69b4";

const styles = StyleSheet.create({
    header: { padding: 12, backgroundColor: "#fff0f5", borderBottomWidth: 1, borderColor: "#f0cce0" },
    name: { fontSize: 18, fontWeight: "600" },
    online: { color: "green", marginTop: 4 },
    offline: { color: "gray", marginTop: 4 },
    container: { flex: 1, backgroundColor: PINK },
    bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16, marginVertical: 6 },
    me: { alignSelf: "flex-end", backgroundColor: "#ffb6c1" },
    you: { alignSelf: "flex-start", backgroundColor: "#fff" },
    msgText: { fontSize: 16 },
    meta: { fontSize: 11, opacity: 0.6, marginTop: 4, alignSelf: "flex-end" },
    typing: { textAlign: "center", marginBottom: 6, opacity: 0.7 },
    inputBar: { flexDirection: "row", padding: 10, backgroundColor: "#fff", borderTopWidth: 1, borderColor: "#eee" },
    input: { flex: 1, backgroundColor: "#f9f9f9", borderRadius: 20, paddingHorizontal: 12 },
    sendBtn: { marginLeft: 8, backgroundColor: ROSE, borderRadius: 20, paddingVertical: 10, paddingHorizontal: 16 },
});
