import React, { useState, useEffect, useRef, useMemo } from 'react';
import './App.css';

// Initial template JSON strings for the message sender
const JSON_TEMPLATES = {
  ping: JSON.stringify({ event: "ping", clientTime: Date.now() }, null, 2),
  requestData: JSON.stringify({ action: "subscribe", topic: "telemetry", rateMs: 1000 }, null, 2),
  customEvent: JSON.stringify({ type: "notification", user: "system_admin", text: "Dashboard connected" }, null, 2),
};

function App() {
  // Connection state
  const [url, setUrl] = useState('ws://localhost:8080');
  const [status, setStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'error'
  const [autoReconnect, setAutoReconnect] = useState(true);
  
  // Data Stream & Buffer state
  const [messages, setMessages] = useState([]);
  const [isPaused, setIsPaused] = useState(false);
  const [bufferedMessages, setBufferedMessages] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState('all'); // 'all' | 'in' | 'out'
  const [selectedMessage, setSelectedMessage] = useState(null);
  
  // Send Message panel state
  const [sendMessageText, setSendMessageText] = useState(JSON_TEMPLATES.ping);
  const [sentHistory, setSentHistory] = useState([]);
  
  // Simulation state
  const [isSimulating, setIsSimulating] = useState(false);
  const [simulationSpeed, setSimulationSpeed] = useState(1000); // ms
  
  // Charts & Statistics state
  const [stats, setStats] = useState({
    totalReceived: 0,
    totalSent: 0,
    errorCount: 0,
    totalBytes: 0,
    typeCounts: {}
  });
  const [chartMetric, setChartMetric] = useState('msgRate'); // 'msgRate' | 'payloadSize' | 'cpuValue'
  const [chartData, setChartData] = useState(Array(15).fill(0)); // Keep rolling 15 data points
  
  // References
  const ws = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const simulationIntervalRef = useRef(null);
  const messageIdCounterRef = useRef(1);
  const currentSecondCountRef = useRef(0);
  const messageRateIntervalRef = useRef(null);
  
  // Verify if input editor JSON is valid
  const isValidJson = useMemo(() => {
    try {
      JSON.parse(sendMessageText);
      return true;
    } catch (e) {
      return false;
    }
  }, [sendMessageText]);

  // Escape HTML helper for JSON high-lighting
  const escapeHtml = (text) => {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  };

  // Syntax highlighting for JSON display
  const syntaxHighlight = (jsonObj) => {
    if (!jsonObj) return '';
    try {
      const jsonStr = JSON.stringify(jsonObj, null, 2);
      const escaped = escapeHtml(jsonStr);
      return escaped.replace(
        /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
        (match) => {
          let cls = 'code-n'; // default number
          if (/^"/.test(match)) {
            if (/:$/.test(match)) {
              cls = 'code-k'; // key
            } else {
              cls = 'code-s'; // string
            }
          } else if (/true|false/.test(match)) {
            cls = 'code-b'; // boolean
          } else if (/null/.test(match)) {
            cls = 'code-u'; // null
          }
          return `<span class="${cls}">${match}</span>`;
        }
      );
    } catch (e) {
      return escapeHtml(String(jsonObj));
    }
  };

  // Establish connection to WebSocket
  const connect = () => {
    if (ws.current) {
      ws.current.close();
    }
    
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
    }

    setStatus('connecting');
    addSystemLog(`Connecting to ${url}...`, 'system');

    try {
      ws.current = new WebSocket(url);

      ws.current.onopen = () => {
        setStatus('connected');
        addSystemLog(`Connected to WebSocket server at ${url}`, 'success');
      };

      ws.current.onmessage = (event) => {
        handleIncomingMessage(event.data);
      };

      ws.current.onerror = (error) => {
        setStatus('error');
        addSystemLog(`WebSocket error occurred on ${url}`, 'error');
        setStats(prev => ({ ...prev, errorCount: prev.errorCount + 1 }));
      };

      ws.current.onclose = (event) => {
        setStatus('disconnected');
        addSystemLog(`Connection closed: ${event.reason || 'No reason specified'} (code: ${event.code})`, 'info');
        
        // Auto reconnect logic
        if (autoReconnect && event.code !== 1000) { // Code 1000 is normal closure (e.g. manual disconnect)
          addSystemLog(`Attempting auto-reconnection in 3 seconds...`, 'system');
          reconnectTimeoutRef.current = setTimeout(() => {
            connect();
          }, 3000);
        }
      };
    } catch (error) {
      setStatus('error');
      addSystemLog(`Failed to create WebSocket client: ${error.message}`, 'error');
    }
  };

  // Close connection
  const disconnect = () => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
    }
    if (ws.current) {
      // Close with normal status code to prevent auto reconnect
      ws.current.close(1000, "User disconnected");
    }
    setStatus('disconnected');
    addSystemLog('Disconnected manually.', 'info');
  };

  // Send a custom message
  const sendMessage = () => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) {
      addSystemLog("Cannot send message: WebSocket is not connected.", "error");
      return;
    }

    try {
      const parsed = JSON.parse(sendMessageText);
      const jsonStr = JSON.stringify(parsed);
      ws.current.send(jsonStr);

      const size = new Blob([jsonStr]).size;
      const newMsg = {
        id: messageIdCounterRef.current++,
        timestamp: new Date().toLocaleTimeString() + '.' + String(Date.now() % 1000).padStart(3, '0'),
        direction: 'out',
        type: parsed.type || parsed.event || 'custom',
        size: size,
        raw: jsonStr,
        data: parsed
      };

      // Add to main timeline
      setMessages(prev => [newMsg, ...prev].slice(0, 100)); // Cap log size to 100
      setSentHistory(prev => [jsonStr, ...prev.filter(x => x !== jsonStr)].slice(0, 5));
      setStats(prev => ({
        ...prev,
        totalSent: prev.totalSent + 1
      }));
    } catch (e) {
      addSystemLog("Invalid JSON format in message editor.", "error");
    }
  };

  // Helper to log system events inside the timeline
  const addSystemLog = (message, logType = 'info') => {
    const sysMsg = {
      id: messageIdCounterRef.current++,
      timestamp: new Date().toLocaleTimeString(),
      direction: 'system',
      type: logType,
      size: 0,
      raw: JSON.stringify({ message }),
      data: { message, isSystem: true, level: logType }
    };
    
    setMessages(prev => [sysMsg, ...prev].slice(0, 100));
  };

  // Process incoming messages (either real socket or mock data)
  const handleIncomingMessage = (rawData) => {
    const size = new Blob([rawData]).size;
    currentSecondCountRef.current += 1;

    let parsed = null;
    let type = 'raw';
    let isError = false;

    try {
      parsed = JSON.parse(rawData);
      type = parsed.type || parsed.event || 'json';
    } catch (e) {
      parsed = { raw: rawData, parseError: e.message };
      type = 'invalid-json';
      isError = true;
    }

    const newMsg = {
      id: messageIdCounterRef.current++,
      timestamp: new Date().toLocaleTimeString() + '.' + String(Date.now() % 1000).padStart(3, '0'),
      direction: 'in',
      type: type,
      size: size,
      raw: rawData,
      data: parsed
    };

    // Buffer or directly show
    if (isPaused) {
      setBufferedMessages(prev => [newMsg, ...prev]);
    } else {
      setMessages(prev => [newMsg, ...prev].slice(0, 100));
      // Auto select if first message
      setSelectedMessage(prev => prev === null ? newMsg : prev);
    }

    // Update stats
    setStats(prev => {
      const typeCounts = { ...prev.typeCounts };
      typeCounts[type] = (typeCounts[type] || 0) + 1;
      
      return {
        ...prev,
        totalReceived: prev.totalReceived + 1,
        totalBytes: prev.totalBytes + size,
        errorCount: isError ? prev.errorCount + 1 : prev.errorCount,
        typeCounts
      };
    });

    // Extract value for sparkline if chart metric matches payload
    if (chartMetric === 'payloadSize') {
      setChartData(prev => [...prev.slice(1), size]);
    } else if (chartMetric === 'cpuValue' && parsed && parsed.cpu !== undefined) {
      setChartData(prev => [...prev.slice(1), Number(parsed.cpu)]);
    } else if (chartMetric === 'cpuValue' && parsed && parsed.amount !== undefined) {
      // support order/transaction amounts too
      setChartData(prev => [...prev.slice(1), Number(parsed.amount)]);
    }
  };

  // Effect: Manage Message Rate updates & charts
  useEffect(() => {
    messageRateIntervalRef.current = setInterval(() => {
      const rate = currentSecondCountRef.current;
      currentSecondCountRef.current = 0;

      if (chartMetric === 'msgRate') {
        setChartData(prev => [...prev.slice(1), rate]);
      }
    }, 1000);

    return () => {
      clearInterval(messageRateIntervalRef.current);
    };
  }, [chartMetric]);

  // Effect: Client-side Mock Data Generator
  useEffect(() => {
    if (isSimulating) {
      addSystemLog("Data Simulator started.", "success");
      
      const sendMock = () => {
        const events = [
          // Telemetry event
          () => JSON.stringify({
            type: "telemetry",
            cpu: +(Math.random() * 40 + 20).toFixed(1),
            memory: +(Math.random() * 30 + 50).toFixed(1),
            temp: +(Math.random() * 20 + 45).toFixed(1),
            uptimeSec: Math.floor(Date.now() / 1000) % 86400,
            status: Math.random() > 0.05 ? "nominal" : "warning"
          }),
          // Order/Transaction event
          () => JSON.stringify({
            type: "transaction",
            orderId: "TX-" + Math.floor(Math.random() * 9000 + 1000),
            amount: +(Math.random() * 200 + 10).toFixed(2),
            items: Math.floor(Math.random() * 5) + 1,
            currency: "USD",
            gateway: Math.random() > 0.3 ? "stripe" : "paypal"
          }),
          // System logging event
          () => JSON.stringify({
            type: "log",
            level: Math.random() > 0.8 ? "warn" : "info",
            service: ["auth-service", "gateway-api", "db-writer", "cache-redis"][Math.floor(Math.random() * 4)],
            message: `Event processed code ${Math.floor(Math.random() * 100)}`
          }),
          // User action event
          () => JSON.stringify({
            type: "user_action",
            user: "user_" + Math.floor(Math.random() * 100),
            action: ["view_item", "add_to_cart", "search", "checkout"][Math.floor(Math.random() * 4)],
            page: "/store/product-" + Math.floor(Math.random() * 10)
          })
        ];

        const randomEventIndex = Math.floor(Math.random() * events.length);
        const randomPayload = events[randomEventIndex]();
        handleIncomingMessage(randomPayload);
      };

      simulationIntervalRef.current = setInterval(sendMock, simulationSpeed);
    } else {
      if (simulationIntervalRef.current) {
        clearInterval(simulationIntervalRef.current);
        addSystemLog("Data Simulator stopped.", "info");
      }
    }

    return () => {
      if (simulationIntervalRef.current) {
        clearInterval(simulationIntervalRef.current);
      }
    };
  }, [isSimulating, simulationSpeed, chartMetric]);

  // Clean up Web Socket on unmount
  useEffect(() => {
    return () => {
      if (ws.current) {
        ws.current.close();
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
    };
  }, []);

  // Flush buffered messages
  const resumeFeed = () => {
    setMessages(prev => [...bufferedMessages, ...prev].slice(0, 100));
    setBufferedMessages([]);
    setIsPaused(false);
  };

  // Clear timeline list
  const clearTimeline = () => {
    setMessages([]);
    setBufferedMessages([]);
    setSelectedMessage(null);
    addSystemLog("Timeline logs cleared.", "info");
  };

  // Reset metrics
  const resetStats = () => {
    setStats({
      totalReceived: 0,
      totalSent: 0,
      errorCount: 0,
      totalBytes: 0,
      typeCounts: {}
    });
    setChartData(Array(15).fill(0));
    addSystemLog("Dashboard metrics reset.", "info");
  };

  // Quick template selection
  const selectTemplate = (name) => {
    setSendMessageText(JSON_TEMPLATES[name]);
  };

  // Format bytes helper
  const formatBytes = (bytes) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // Filter messages based on search query & filters
  const filteredMessages = useMemo(() => {
    return messages.filter(msg => {
      // 1. Direction Filter
      if (directionFilter === 'in' && msg.direction !== 'in') return false;
      if (directionFilter === 'out' && msg.direction !== 'out') return false;

      // 2. Search Query Filter
      if (!searchQuery.trim()) return true;
      const lowerQuery = searchQuery.toLowerCase();
      const matchType = msg.type.toLowerCase().includes(lowerQuery);
      const matchRaw = msg.raw.toLowerCase().includes(lowerQuery);
      return matchType || matchRaw;
    });
  }, [messages, searchQuery, directionFilter]);

  // Compute stats details
  const averageSize = useMemo(() => {
    if (stats.totalReceived === 0) return '0 B';
    return formatBytes(Math.round(stats.totalBytes / stats.totalReceived));
  }, [stats.totalBytes, stats.totalReceived]);

  const currentMsgRate = useMemo(() => {
    if (chartMetric === 'msgRate') {
      return chartData[chartData.length - 1];
    }
    return 0;
  }, [chartData, chartMetric]);

  // Build SVG Path points for Sparkline
  const svgSparklinePoints = useMemo(() => {
    const width = 500;
    const height = 100;
    const padding = 5;
    
    const maxVal = Math.max(...chartData, 1);
    const minVal = 0;
    const delta = maxVal - minVal;

    const points = chartData.map((val, index) => {
      const x = padding + (index * (width - 2 * padding)) / (chartData.length - 1);
      // Invert Y axis for screen space
      const y = height - padding - ((val - minVal) * (height - 2 * padding)) / delta;
      return { x, y, val };
    });

    const pathD = points.length > 0 
      ? `M ${points[0].x} ${points[0].y} ` + points.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ')
      : '';

    const areaD = points.length > 0
      ? `${pathD} L ${points[points.length - 1].x} ${height} L ${points[0].x} ${height} Z`
      : '';

    return { pathD, areaD, points, maxVal };
  }, [chartData]);

  return (
    <div className="dashboard-container">
      {/* HEADER SECTION */}
      <header className="dashboard-header">
        <div className="dashboard-title">
          <div className="logo-icon">🗲</div>
          <div>
            <h1>WebSocket Pulse</h1>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
              Real-time WebSocket data telemetry & inspection console
            </p>
          </div>
        </div>
        
        <div className="header-controls">
          {/* Status Badge */}
          <div className="status-indicator">
            <span className={`status-dot ${status}`}></span>
            <span style={{ textTransform: 'capitalize' }}>{status}</span>
          </div>

          {/* Quick Connect Trigger */}
          {status === 'connected' || status === 'connecting' ? (
            <button className="btn btn-danger" onClick={disconnect}>
              Disconnect
            </button>
          ) : (
            <button className="btn btn-success" onClick={connect}>
              Connect
            </button>
          )}
        </div>
      </header>

      {/* METRICS ROW CARDS */}
      <section className="metrics-grid">
        <div className="metric-card">
          <span className="metric-label">Live Data Stream</span>
          <div className="metric-value" style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span>{stats.totalReceived}</span>
            <span style={{ fontSize: '14px', color: 'var(--success-color)', fontWeight: 600 }}>
              +{currentMsgRate}/s
            </span>
          </div>
          <span className="metric-subtext">Total messages received</span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Bandwidth Usage</span>
          <span className="metric-value">{formatBytes(stats.totalBytes)}</span>
          <span className="metric-subtext">Avg payload size: {averageSize}</span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Outgoing Traffic</span>
          <span className="metric-value">{stats.totalSent}</span>
          <span className="metric-subtext">Command payloads dispatched</span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Client Health</span>
          <span className="metric-value" style={{ color: stats.errorCount > 0 ? 'var(--error-color)' : 'var(--success-color)' }}>
            {stats.errorCount === 0 ? 'Healthy' : `${stats.errorCount} Errs`}
          </span>
          <span className="metric-subtext">JSON parsing errors & dropped connections</span>
        </div>
      </section>

      {/* MAIN LAYOUT SPLIT */}
      <main className="dashboard-layout">
        
        {/* LEFT COLUMN: CONNECTION CONTROL, TELEMETRY GRAPH, SEND ACTIONS */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">🎛️ Control Room</h2>
            <button className="btn btn-secondary" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={resetStats}>
              Reset Metrics
            </button>
          </div>

          <div className="left-panel-content">
            
            {/* Connection URL Bar */}
            <div className="connection-config">
              <input
                type="text"
                className="input-field"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="ws://..."
                disabled={status === 'connected' || status === 'connecting'}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                />
                Auto Reconnect
              </label>
            </div>

            {/* Client Simulation Toggle */}
            <div className="sim-controls-bar">
              <span className="sim-toggle-label">
                <div className="switch-wrapper">
                  <input
                    type="checkbox"
                    className="switch-input"
                    checked={isSimulating}
                    onChange={(e) => setIsSimulating(e.target.checked)}
                    id="sim-switch"
                  />
                  <label className="switch-slider" htmlFor="sim-switch"></label>
                </div>
                Simulator Feed ({isSimulating ? 'Active' : 'Offline'})
              </span>
              <div>
                <span style={{ marginRight: '6px', color: 'var(--text-secondary)' }}>Interval:</span>
                <select
                  className="sim-speed-select"
                  value={simulationSpeed}
                  onChange={(e) => setSimulationSpeed(Number(e.target.value))}
                >
                  <option value="500">Fast (500ms)</option>
                  <option value="1000">Normal (1s)</option>
                  <option value="2000">Slow (2s)</option>
                  <option value="5000">Very Slow (5s)</option>
                </select>
              </div>
            </div>

            {/* Sparkline Plotting Telemetry */}
            <div className="chart-container">
              <div className="chart-title">
                <span>📈 Telemetry Sparkline</span>
                <select 
                  className="sim-speed-select"
                  value={chartMetric} 
                  onChange={(e) => {
                    setChartMetric(e.target.value);
                    setChartData(Array(15).fill(0));
                  }}
                  style={{ border: 'none', background: 'transparent', padding: 0, fontWeight: 600, color: 'var(--accent-color)', cursor: 'pointer' }}
                >
                  <option value="msgRate">Throughput (Msg/sec)</option>
                  <option value="payloadSize">Payload Size (Bytes)</option>
                  <option value="cpuValue">Value Plot (CPU/Amount)</option>
                </select>
              </div>

              <div className="chart-canvas-wrapper">
                <svg className="sparkline-svg" viewBox="0 0 500 100" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="sparkline-grad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--accent-color)" stopOpacity="0.4" />
                      <stop offset="100%" stopColor="var(--accent-color)" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  
                  {/* Shaded Area Under Curve */}
                  {svgSparklinePoints.areaD && (
                    <path d={svgSparklinePoints.areaD} fill="url(#sparkline-grad)" />
                  )}

                  {/* Sparkline Curve */}
                  {svgSparklinePoints.pathD && (
                    <path d={svgSparklinePoints.pathD} fill="none" stroke="var(--accent-color)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  )}

                  {/* Node Dots */}
                  {svgSparklinePoints.points.map((p, idx) => (
                    <circle
                      key={idx}
                      cx={p.x}
                      cy={p.y}
                      r="3.5"
                      fill="var(--bg-card)"
                      stroke="var(--accent-color)"
                      strokeWidth="2"
                    />
                  ))}
                </svg>
              </div>
              <div className="chart-tooltip">
                Peak: {svgSparklinePoints.maxVal.toFixed(1)}
              </div>
            </div>

            {/* Message Dispatcher Form */}
            <div className="sender-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>✉️ Dispatch Command Payload</span>
                <div className="template-buttons">
                  <button className="template-btn" onClick={() => selectTemplate('ping')}>Ping</button>
                  <button className="template-btn" onClick={() => selectTemplate('requestData')}>Subscribe</button>
                  <button className="template-btn" onClick={() => selectTemplate('customEvent')}>Notification</button>
                </div>
              </div>
              
              <div className="editor-wrapper">
                <textarea
                  className="textarea-editor"
                  value={sendMessageText}
                  onChange={(e) => setSendMessageText(e.target.value)}
                  placeholder="{ 'action': 'message' }"
                />
                <div className="editor-validation">
                  {isValidJson ? (
                    <span className="valid-badge">✓ Valid JSON</span>
                  ) : (
                    <span className="invalid-badge">✗ Invalid JSON</span>
                  )}
                </div>
              </div>

              <div className="sender-actions">
                <div className="sender-history-popover">
                  {sentHistory.length > 0 && (
                    <span>Last sent: {JSON.parse(sentHistory[0]).event || JSON.parse(sentHistory[0]).type || 'custom'}</span>
                  )}
                </div>
                <button
                  className="btn btn-primary"
                  onClick={sendMessage}
                  disabled={status !== 'connected' || !isValidJson}
                >
                  Send Payload
                </button>
              </div>
            </div>

          </div>
        </section>

        {/* RIGHT COLUMN: EVENT FLOW MONITOR & DETAIL INSPECTOR */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">📊 Event Stream & Analysis</h2>
            <div className="panel-actions">
              {isPaused ? (
                <button className="btn btn-secondary btn-success" style={{ fontSize: '11px', padding: '4px 8px', color: 'white' }} onClick={resumeFeed}>
                  ▶ Resume Feed
                </button>
              ) : (
                <button className="btn btn-secondary" style={{ fontSize: '11px', padding: '4px 8px' }} onClick={() => setIsPaused(true)}>
                  ⏸ Pause Feed
                </button>
              )}
              <button className="btn btn-secondary btn-danger" style={{ fontSize: '11px', padding: '4px 8px', color: 'white' }} onClick={clearTimeline}>
                Clear Logs
              </button>
            </div>
          </div>

          <div className="feed-content">
            
            {/* Filter Toolbar */}
            <div className="filter-bar">
              <input
                type="text"
                className="input-field"
                style={{ fontSize: '13px', padding: '8px 12px' }}
                placeholder="🔍 Search payload keys, values or types..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <select
                className="sim-speed-select"
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value)}
                style={{ width: '90px' }}
              >
                <option value="all">All</option>
                <option value="in">Incoming</option>
                <option value="out">Outgoing</option>
              </select>
            </div>

            {/* Buffer Banner */}
            {isPaused && bufferedMessages.length > 0 && (
              <div className="paused-banner" onClick={resumeFeed}>
                <span>⏸ {bufferedMessages.length} message(s) buffered. Click to release and resume.</span>
              </div>
            )}

            {/* Split Grid between timeline stream and message inspector details */}
            <div className="feed-split-layout">
              
              {/* Messages log list */}
              <div className="messages-list-wrapper">
                {filteredMessages.length === 0 ? (
                  <div className="messages-empty-state">
                    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5h1.5m-1.5 3h1.5m-7.5 3h7.5m-7.5 3h7.5m3-9h3.375c.621 0 1.125.504 1.125 1.125V18a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 18V6A2.25 2.25 0 015.25 3.75h9L18 7.5z" />
                    </svg>
                    <div>
                      <p style={{ fontWeight: 650, margin: '0 0 4px', color: 'var(--text-primary)' }}>No events captured</p>
                      <p style={{ fontSize: '12px', margin: 0 }}>Start simulation or open a WebSocket connection to stream messages</p>
                    </div>
                  </div>
                ) : (
                  filteredMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`msg-item ${selectedMessage?.id === msg.id ? 'selected' : ''} ${msg.direction === 'out' ? 'outgoing' : ''}`}
                      onClick={() => setSelectedMessage(msg)}
                    >
                      <div className="msg-header">
                        <div className="msg-tag-row">
                          {msg.direction !== 'system' && (
                            <span className={`msg-direction-badge ${msg.direction === 'in' ? 'in' : 'out'}`}>
                              {msg.direction}
                            </span>
                          )}
                          <span className="msg-type-badge">{msg.type}</span>
                        </div>
                        <span className="msg-time">{msg.timestamp}</span>
                      </div>
                      
                      <div className="msg-preview">
                        {msg.direction === 'system' ? msg.data.message : msg.raw}
                      </div>

                      {msg.direction !== 'system' && (
                        <div className="msg-meta-info">
                          <span>Size: {msg.size} Bytes</span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Inspect Selected Message panel */}
              <div className="inspector-pane">
                <div className="inspector-header">
                  <span className="inspector-title">
                    🔍 Payload Analyzer {selectedMessage ? `(ID: #${selectedMessage.id})` : ''}
                  </span>
                  {selectedMessage && selectedMessage.direction !== 'system' && (
                    <button
                      className="template-btn"
                      onClick={() => {
                        navigator.clipboard.writeText(JSON.stringify(selectedMessage.data, null, 2));
                        addSystemLog("Payload copied to clipboard", "success");
                      }}
                    >
                      📋 Copy Plain
                    </button>
                  )}
                </div>
                
                {selectedMessage ? (
                  <pre 
                    className="inspector-body"
                    dangerouslySetInnerHTML={{ __html: syntaxHighlight(selectedMessage.data) }}
                  />
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-secondary)', fontSize: '13px' }}>
                    Select an event card above to view the structured JSON analysis
                  </div>
                )}
              </div>

            </div>

          </div>
        </section>

      </main>
      
      {/* FOOTER */}
      <footer style={{ marginTop: '30px', textAlign: 'center', fontSize: '12px', color: 'var(--text-secondary)', borderTop: '1px solid var(--border-color)', paddingTop: '15px' }}>
        WebSocket Pulse Dashboard &bull; Designed to run with React and Vite. Active Workspace: <span style={{ fontFamily: 'var(--font-mono)' }}>frontend</span>
      </footer>
    </div>
  );
}

export default App;
