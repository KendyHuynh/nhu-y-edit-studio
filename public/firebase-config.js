/**
 * Cấu hình Firebase cho Như Ý Edit Studio.
 *
 * Cách lấy cấu hình (miễn phí trên Firebase Console):
 * 1. Vào https://console.firebase.google.com/ -> Tạo project mới (ví dụ: nhu-y-edit-studio)
 * 2. Bật Firestore Database (chọn vùng asia-southeast1 - Singapore cho tốc độ nhanh ở Việt Nam)
 * 3. Bật Authentication -> Sign-in method -> Anonymous (Ẩn danh)
 * 4. Vào Project Settings -> Your apps -> Add Web App (</>) -> Copy firebaseConfig dán vào dưới đây
 *    (hoặc dán trực tiếp trong giao diện ứng dụng ở nút "Cloud & Data" -> tab "Firebase").
 */
window.NHU_Y_FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};
