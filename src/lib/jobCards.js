export const JOB_STATUSES = ['Baru', 'Diagnos', 'Tunggu Parts', 'Sedang Repair', 'Siap', 'Collected']

export function normalizePlateNo(value = '') {
  return String(value).toUpperCase().replace(/[^A-Z0-9]/g, '')
}

// Nombor pelanggan -> format antarabangsa untuk link wa.me.
// Malaysia: "012-345 6789" / "12-345 6789" / "+60 12..." -> "60123456789"
// Singapura: "9123 4567" (8 digit, mula 3/6/8/9) / "+65 9123 4567" -> "6591234567"
// "00..." (kod dail antarabangsa) dibuang. Nombor lain dibiarkan seperti ditaip.
export function whatsappNumber(value = '') {
  let digits = String(value).replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (!digits) return ''
  if (/^[3689]\d{7}$/.test(digits)) return `65${digits}`
  if (/^0\d{8,10}$/.test(digits)) return `6${digits}`
  if (/^1\d{8,9}$/.test(digits)) return `60${digits}`
  return digits
}

export function newJobCardDraft(staffId = '') {
  return {
    plate_no: '',
    car_model: '',
    customer_name: '',
    customer_phone: '',
    customer_complaint: '',
    mileage_km: '',
    check_in_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
    status: 'Baru',
    notes: '',
    assigned_staff: staffId,
    job_items: [{ description: '', is_done: false }],
    job_parts: [],
  }
}

export function compressImage(file, maxSize = 1600) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const url = URL.createObjectURL(file)
    image.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(url)
        if (blob) resolve(blob)
        else reject(new Error('Image could not be processed.'))
      }, 'image/jpeg', 0.82)
    }
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Invalid image.')) }
    image.src = url
  })
}
