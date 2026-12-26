;;; feishu-demo.el --- Thin Emacs UI over the standalone feishu-protocol demo HTTP API -*- lexical-binding: t; -*-

;; Requires GNU Emacs 29+ (built-in json/url only). The Demo server must be running:
;;   node demo/server.cjs
;; Then:
;;   M-x feishu-demo-open
;;   RET on a chat button opens full history; g refreshes; s sends; r replies at point.
;; This file is a thin UI, deliberately not reimplementing protobuf/cookies in Elisp.

(require 'json)
(require 'url)
(require 'url-util)
(require 'button)
(require 'subr-x)

(defgroup feishu-demo nil
  "Thin Emacs UI for the local Feishu protocol demo."
  :group 'applications)

(defcustom feishu-demo-base-url "http://127.0.0.1:3377"
  "Base URL of the local feishu-protocol demo server."
  :type 'string)

(defvar feishu-demo--last-response nil "Last parsed JSON response (debug aid).")
(defvar-local feishu-demo-chat-id nil)
(defvar-local feishu-demo-chat-title nil)
(defvar-local feishu-demo--last-message-position nil)

;; ---------------------------------------------------------------------------
;; HTTP/JSON helpers
;; ---------------------------------------------------------------------------

(defun feishu-demo--url-encode (s)
  "Percent-encode S as UTF-8 for a query parameter."
  (mapconcat (lambda (b) (format "%%%02X" b))
             (string-to-list (encode-coding-string s 'utf-8)) ""))

(defun feishu-demo--decode-response (buf)
  "Extract and parse the JSON body from Emacs url-create response buffer BUF."
  (with-current-buffer buf
    (let ((status (bound-and-true-p url-http-response-status)))
      (goto-char (point-min))
      (unless (re-search-forward "\r?\n\r?\n" nil t)
        (error "Feishu demo: malformed HTTP response"))
      (let* ((raw (buffer-substring-no-properties (point) (point-max)))
             (text (if (multibyte-string-p raw) raw (decode-coding-string raw 'utf-8)))
             (parsed (ignore-errors
                       (json-parse-string text :object-type 'alist :array-type 'list
                                          :null-object nil :false-object nil))))
        (setq feishu-demo--last-response parsed)
        (if (and status (>= status 400))
            (error "Feishu demo HTTP %s: %s" status
                   (or (and (listp parsed) (alist-get 'error parsed)) text))
          (or parsed (error "Feishu demo: invalid JSON: %s" (substring text 0 (min 200 (length text))))))))))

(defun feishu-demo--request (method path &optional body)
  "Call the Demo HTTP API. METHOD is \"GET\"/\"POST\", PATH starts with /. BODY is an alist."
  (let* ((url-request-method method)
         (url-request-extra-headers (when body (list (cons "Content-Type" "application/json"))))
         (url-request-data (when body (encode-coding-string (json-encode body) 'utf-8)))
         (url-proxy-services nil)
         (url (concat (string-trim-right feishu-demo-base-url) path))
         (buf (url-retrieve-synchronously url t t 30)))
    (unless buf (error "Feishu demo: request timed out: %s" path))
    (unwind-protect
        (feishu-demo--decode-response buf)
      (when (buffer-live-p buf) (kill-buffer buf)))))

(defun feishu-demo--fmt-time (v)
  (if (and v (not (string= "" (format "%s" v))))
      (format-time-string "%m-%d %H:%M:%S"
                          (seconds-to-time (string-to-number (format "%s" v))))
    "--"))

;; ---------------------------------------------------------------------------
;; Chat list
;; ---------------------------------------------------------------------------

(defun feishu-demo--render-chats (data)
  (let ((chats (alist-get 'chats data))
        (inhibit-read-only t))
    (erase-buffer)
    (insert (format "Feishu chats (%d)   g=refresh  RET=open  q=quit\n\n" (length chats)))
    (dolist (c chats)
      (let* ((id (alist-get 'chat_id c))
             (title (or (alist-get 'title c) id))
             (type (or (alist-get 'type c) ""))
             (unread (or (alist-get 'unread_count c) 0))
             (pos (or (alist-get 'last_message_position c) "?")))
        (insert-text-button title
                            'follow-link t
                            'help-echo id
                            'action (lambda (_) (feishu-demo-open-chat id title)))
        (insert (format "  [%s] members=%s last_position=%s unread=%s\n"
                        type (or (alist-get 'member_count c) "?") pos unread)))))
  (goto-char (point-min)))

(define-derived-mode feishu-demo-chat-list-mode special-mode "Feishu-Chats"
  "Major mode for the Feishu chat list (local demo API)."
  (setq-local truncate-lines t))

(define-key feishu-demo-chat-list-mode-map (kbd "g") #'feishu-demo-open)
(define-key feishu-demo-chat-list-mode-map (kbd "q") #'quit-window)
(define-key feishu-demo-chat-list-mode-map (kbd "RET") #'feishu-demo-open-chat-at-point)

(defun feishu-demo-open-chat-at-point ()
  "Open the chat button at point (or at bol)."
  (interactive)
  (let ((b (or (button-at (point)) (button-at (line-beginning-position)))))
    (if b (push-button (button-start b))
      (user-error "No chat button at point"))))

(defun feishu-demo-open ()
  "Open the Feishu chat list from the local Demo server."
  (interactive)
  (let* ((data (feishu-demo--request "GET" "/api/chats"))
         (buf (get-buffer-create "*Feishu chats*")))
    (with-current-buffer buf
      (feishu-demo-chat-list-mode)
      (feishu-demo--render-chats data))
    (pop-to-buffer buf)))

;; ---------------------------------------------------------------------------
;; Messages
;; ---------------------------------------------------------------------------

(defun feishu-demo--render-messages (data)
  (let ((messages (alist-get 'messages data))
        (inhibit-read-only t))
    (erase-buffer)
    (insert (format "%s — %s 条 · last_position=%s · 完整历史\n\n"
                    (or feishu-demo-chat-title feishu-demo-chat-id)
                    (or (alist-get 'count data) (length messages))
                    (or (alist-get 'last_message_position data) "?")))
    (dolist (m messages)
      (let* ((start (point))
             (id (alist-get 'id m))
             (type (or (alist-get 'type m) "?"))
             (status (or (alist-get 'status m) ""))
             (from (or (alist-get 'from_id m) "?"))
             (root (alist-get 'root_id m))
             (text (or (alist-get 'text m) "")))
        (insert (format "%s  %s  from %s" (feishu-demo--fmt-time (alist-get 'create_time m)) type from))
        (unless (string= status "NORMAL")
          (insert (format "  [%s]" status)))
        (when root (insert (format "  reply->%s" root)))
        (insert "\n")
        (if (string-empty-p text) (insert "[无可显示文本]") (insert text))
        (insert "\n\n")
        (put-text-property start (point) 'feishu-demo-message-id id))))
  (goto-char (point-min)))

(define-derived-mode feishu-demo-messages-mode special-mode "Feishu-Messages"
  "Major mode for one Feishu chat's full history (local demo API)."
  (setq-local truncate-lines nil)
  (setq-local word-wrap t))

(define-key feishu-demo-messages-mode-map (kbd "g") #'feishu-demo-refresh-messages)
(define-key feishu-demo-messages-mode-map (kbd "s") #'feishu-demo-send)
(define-key feishu-demo-messages-mode-map (kbd "r") #'feishu-demo-reply-at-point)
(define-key feishu-demo-messages-mode-map (kbd "q") #'quit-window)

(defun feishu-demo-refresh-messages ()
  "Reload the full history of the current chat."
  (interactive)
  (unless feishu-demo-chat-id (user-error "No Feishu chat buffer"))
  (let* ((path (concat "/api/messages?chat_id="
                       (feishu-demo--url-encode feishu-demo-chat-id)))
         (data (feishu-demo--request "GET" path)))
    (setq-local feishu-demo--last-message-position
                (alist-get 'last_message_position data))
    (feishu-demo--render-messages data)))

(defun feishu-demo-open-chat (chat-id &optional title)
  "Open full history for CHAT-ID from the local Demo server."
  (interactive (list (read-string "Chat id: ") nil))
  (let* ((path (concat "/api/messages?chat_id=" (feishu-demo--url-encode chat-id)))
         (data (feishu-demo--request "GET" path))
         (name (or title chat-id))
         (buf (get-buffer-create (format "*Feishu: %s*" name))))
    (with-current-buffer buf
      (feishu-demo-messages-mode)
      (setq-local feishu-demo-chat-id chat-id)
      (setq-local feishu-demo-chat-title name)
      (setq-local feishu-demo--last-message-position
                  (alist-get 'last_message_position data))
      (feishu-demo--render-messages data))
    (pop-to-buffer buf)))

(defun feishu-demo-message-id-at-point ()
  "Return the message id text property at point, or nil."
  (or (get-text-property (point) 'feishu-demo-message-id)
      (let ((p (previous-single-property-change (point) 'feishu-demo-message-id)))
        (and p (get-text-property p 'feishu-demo-message-id)))))

;; ---------------------------------------------------------------------------
;; Sending (needs auth.allowSend=true in the demo session)
;; ---------------------------------------------------------------------------

(defun feishu-demo--send (text &optional root-id)
  (unless feishu-demo-chat-id (user-error "No Feishu chat buffer"))
  (let* ((payload (list (cons 'chat_id feishu-demo-chat-id) (cons 'text text)))
         (payload (if root-id (cons (cons 'root_id root-id) payload) payload))
         (res (feishu-demo--request "POST" "/api/send" payload)))
    (message "Feishu: sent %s at position %s"
             (alist-get 'message_id res) (alist-get 'position res))
    (feishu-demo-refresh-messages)
    res))

(defun feishu-demo-send (text)
  "Send TEXT to the current chat (requires demo session auth.allowSend)."
  (interactive "sMessage (leave empty to cancel): ")
  (unless (string-empty-p text) (feishu-demo--send text)))

(defun feishu-demo-reply-at-point (text)
  "Reply to the message at point with TEXT (requires auth.allowSend)."
  (interactive "sReply (leave empty to cancel): ")
  (let ((mid (feishu-demo-message-id-at-point)))
    (unless mid (user-error "Put point on a message first"))
    (unless (string-empty-p text) (feishu-demo--send text mid))))

(defun feishu-demo-mark-read ()
  "Mark the current chat read up to its lastMessagePosition (needs auth.allowSend)."
  (interactive)
  (unless feishu-demo-chat-id (user-error "No Feishu chat buffer"))
  (let* ((payload (list (cons 'chat_id feishu-demo-chat-id)))
         (res (feishu-demo--request "POST" "/api/read" payload)))
    (message "Feishu: marked read, max_position=%s" (alist-get 'max_position res))))

(defun feishu-demo-recall-at-point ()
  "Recall (DELETE_MESSAGE) the message at point (needs auth.allowSend)."
  (interactive)
  (let ((mid (feishu-demo-message-id-at-point)))
    (unless mid (user-error "Put point on a message first"))
    (when (y-or-n-p (format "Recall message %s? " mid))
      (let ((res (feishu-demo--request "POST" "/api/recall" (list (cons 'message_id mid)))))
        (message "Feishu: recall result=%s" (or (alist-get 'result res) "ok"))
        (feishu-demo-refresh-messages)))))

;; ---------------------------------------------------------------------------
;; Auto refresh: poll /api/position for the current messages buffer.
;; ---------------------------------------------------------------------------

(defvar feishu-demo--poll-timer nil)
(defvar feishu-demo--poll-buffer nil)

(defun feishu-demo--poll-buffer-once ()
  (when (buffer-live-p feishu-demo--poll-buffer)
    (with-current-buffer feishu-demo--poll-buffer
      (when (and (derived-mode-p 'feishu-demo-messages-mode) feishu-demo-chat-id)
        (condition-case err
            (let* ((path (concat "/api/position?chat_id="
                                 (feishu-demo--url-encode feishu-demo-chat-id)))
                   (data (feishu-demo--request "GET" path))
                   (pos (or (alist-get 'last_message_position data) 0)))
              (when (> pos (or feishu-demo--last-message-position -1))
                (feishu-demo-refresh-messages)
                (message "Feishu: new messages (position %s)" pos)))
          (error (message "Feishu poll: %s" (error-message-string err))))))))

(defun feishu-demo-toggle-auto-refresh ()
  "Toggle 5s polling of /api/position for the current chat buffer."
  (interactive)
  (if (timerp feishu-demo--poll-timer)
      (progn
        (cancel-timer feishu-demo--poll-timer)
        (setq feishu-demo--poll-timer nil feishu-demo--poll-buffer nil)
        (message "Feishu auto-refresh OFF"))
    (setq feishu-demo--poll-buffer (current-buffer))
    (setq feishu-demo--poll-timer (run-at-time 2 5 #'feishu-demo--poll-buffer-once))
    (message "Feishu auto-refresh ON (every 5s)")))

;; ---------------------------------------------------------------------------
;; Search current chat (server does local full-history text search)
;; ---------------------------------------------------------------------------

(defun feishu-demo--render-search (data)
  (let ((messages (alist-get 'messages data))
        (inhibit-read-only t))
    (erase-buffer)
    (insert (format "Search '%s' → %s / scanned %s\n\n"
                    (alist-get 'query data) (or (alist-get 'count data) 0)
                    (or (alist-get 'scanned data) 0)))
    (dolist (m messages)
      (insert (format "%s  %s  %s\n%s\n\n"
                      (feishu-demo--fmt-time (alist-get 'create_time m))
                      (alist-get 'id m) (alist-get 'type m)
                      (or (alist-get 'text m) ""))))
    (goto-char (point-min))))

(defun feishu-demo-search (query)
  "Search the full history of the current chat for QUERY."
  (interactive "sSearch current chat: ")
  (unless feishu-demo-chat-id (user-error "No Feishu chat buffer"))
  (let* ((cid feishu-demo-chat-id)
         (path (concat "/api/search?chat_id="
                       (feishu-demo--url-encode cid)
                       "&q=" (feishu-demo--url-encode query)))
         (data (feishu-demo--request "GET" path))
         (buf (get-buffer-create (format "*Feishu search: %s*" query))))
    (with-current-buffer buf
      (feishu-demo-messages-mode)
      (setq-local feishu-demo-chat-id cid)
      (feishu-demo--render-search data))
    (pop-to-buffer buf)))
(define-key feishu-demo-messages-mode-map (kbd "/") #'feishu-demo-search)
(define-key feishu-demo-messages-mode-map (kbd "a") #'feishu-demo-toggle-auto-refresh)
(define-key feishu-demo-messages-mode-map (kbd "m") #'feishu-demo-mark-read)
(define-key feishu-demo-messages-mode-map (kbd "d") #'feishu-demo-recall-at-point)

(provide 'feishu-demo)
;;; feishu-demo.el ends here
