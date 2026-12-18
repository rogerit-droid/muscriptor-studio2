# AuraSonic Studio AI

Nền tảng sản xuất âm nhạc, ca sĩ AI (phong cách Suno), và tạo/ghép video Visualizer tự động theo nhịp điệu — **Chủ dự án: rogerchen (`tranthanh071990pro@gmail.com`)**.

## Nâng cấp cốt lõi
1. **Đa ngôn ngữ (i18n)**: Chuyển đổi tức thì **Tiếng Việt**, **English**, **日本語**, **한국어**, **中文** trên toàn giao diện & lời bài hát AI.
2. **Suno AI Vocal Publisher**:
   - Chuyển thẳng bản phối từ **Piano Roll** sang phòng thu ca sĩ AI.
   - Tùy chỉnh phong cách, ngôn ngữ hát, viết lời có cấu trúc `[Intro]`, `[Verse]`, `[Chorus]`, `[Bridge]`, `[Outro]`.
   - Nghe thử đồng bộ nhịp điệu bằng **Web Audio + Web Speech API**, tải file **MP3 / WAV** thật.
3. **AI Video & Auto-Merger Studio**:
   - Tạo nhiều phân đoạn video ngắn với 3 chế độ Visualizer nhảy theo nhịp FFT/BPM: **Spectrum Bars**, **Circular Wave**, **Neon Particles**.
   - Xem trước trực tiếp trên Canvas, tự động gộp tất cả phân đoạn thành 1 video dài hoàn chỉnh và xuất file **.WebM / .MP4** bằng `MediaRecorder API`.
4. **Hệ thống SaaS & Token Ledger**:
   - Đăng ký/đăng nhập bảo mật PBKDF2-HMAC-SHA256, chống trùng tên bằng **Slug + Base36**, trừ token theo khối lượng công việc, Admin **`tranthanh071990pro@gmail.com`** sử dụng **Free ∞ Tokens**.
   - Tích hợp **API.box Playground**, Personal API Keys (`ms_live_...`), Auto-Pipeline 1 chạm và xuất 11 định dạng file.

## Chạy Local & Deploy Vercel
- **Local**: `python run.py` → mở `http://127.0.0.1:8222`
- **Vercel**: Upload thư mục `muscriptor-studio` lên GitHub / `npx vercel --prod` (đã cấu hình sẵn `vercel.json` và `api/index.py`).
