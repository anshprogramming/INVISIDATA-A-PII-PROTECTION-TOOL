import requests
import sys
import os
import io
from datetime import datetime
from PIL import Image, ImageDraw, ImageFont

class PIIProtectionAPITester:
    def __init__(self, base_url="https://pii-shield-docs.preview.emergentagent.com"):
        self.base_url = base_url
        self.api_url = f"{base_url}/api"
        self.tests_run = 0
        self.tests_passed = 0
        self.test_results = []

    def log_test(self, name, success, details=""):
        """Log test result"""
        self.tests_run += 1
        if success:
            self.tests_passed += 1
            print(f"✅ {name} - PASSED")
        else:
            print(f"❌ {name} - FAILED: {details}")
        
        self.test_results.append({
            "test": name,
            "success": success,
            "details": details
        })

    def test_api_health(self):
        """Test if API is accessible"""
        try:
            response = requests.get(f"{self.api_url}/", timeout=10)
            success = response.status_code == 200
            details = f"Status: {response.status_code}"
            if success:
                details += f", Response: {response.json()}"
            self.log_test("API Health Check", success, details)
            return success
        except Exception as e:
            self.log_test("API Health Check", False, str(e))
            return False

    def create_test_image_with_pii(self):
        """Create a test image with PII data"""
        # Create a white image
        img = Image.new('RGB', (800, 600), color='white')
        draw = ImageDraw.Draw(img)
        
        # Add PII text to the image
        pii_texts = [
            "Name: John Smith",
            "Email: john.smith@example.com", 
            "Phone: +1-555-123-4567",
            "SSN: 123-45-6789",
            "PAN: ABCDE1234F",
            "Aadhaar: 1234 5678 9012",
            "Credit Card: 4532 1234 5678 9012"
        ]
        
        y_position = 50
        for text in pii_texts:
            draw.text((50, y_position), text, fill='black')
            y_position += 40
        
        # Save to bytes
        img_bytes = io.BytesIO()
        img.save(img_bytes, format='PNG')
        img_bytes.seek(0)
        return img_bytes

    def test_file_upload_validation(self):
        """Test file type and size validation"""
        # Test invalid file type
        try:
            files = {'file': ('test.txt', 'invalid content', 'text/plain')}
            response = requests.post(f"{self.api_url}/process-document", files=files, timeout=30)
            success = response.status_code == 400
            details = f"Invalid file type - Status: {response.status_code}"
            self.log_test("File Type Validation", success, details)
        except Exception as e:
            self.log_test("File Type Validation", False, str(e))

        # Test valid PNG file
        try:
            test_image = self.create_test_image_with_pii()
            files = {'file': ('test.png', test_image, 'image/png')}
            response = requests.post(f"{self.api_url}/process-document", files=files, timeout=30)
            success = response.status_code == 200
            details = f"Valid PNG - Status: {response.status_code}"
            if success:
                data = response.json()
                details += f", PII found: {data.get('total_pii_found', 0)}"
            self.log_test("Valid PNG Upload", success, details)
            return response.json() if success else None
        except Exception as e:
            self.log_test("Valid PNG Upload", False, str(e))
            return None

    def test_pii_detection(self, result_data):
        """Test PII detection functionality"""
        if not result_data:
            self.log_test("PII Detection", False, "No result data provided")
            return None
            
        try:
            total_pii = result_data.get('total_pii_found', 0)
            detected_pii = result_data.get('detected_pii', {})
            
            # Check if PII was detected
            success = total_pii > 0
            details = f"Total PII: {total_pii}, Types: {list(detected_pii.keys())}"
            self.log_test("PII Detection", success, details)
            
            return result_data.get('file_id')
        except Exception as e:
            self.log_test("PII Detection", False, str(e))
            return None

    def test_download_functionality(self, file_id):
        """Test download of blurred image"""
        if not file_id:
            self.log_test("Download Functionality", False, "No file ID provided")
            return
            
        try:
            response = requests.get(f"{self.api_url}/download/{file_id}", timeout=30)
            success = response.status_code == 200 and response.headers.get('content-type') == 'image/png'
            details = f"Status: {response.status_code}, Content-Type: {response.headers.get('content-type')}"
            if success:
                details += f", File size: {len(response.content)} bytes"
            self.log_test("Download Functionality", success, details)
        except Exception as e:
            self.log_test("Download Functionality", False, str(e))

    def test_invalid_download(self):
        """Test download with invalid file ID"""
        try:
            response = requests.get(f"{self.api_url}/download/invalid-id", timeout=10)
            success = response.status_code == 404
            details = f"Invalid ID - Status: {response.status_code}"
            self.log_test("Invalid Download ID", success, details)
        except Exception as e:
            self.log_test("Invalid Download ID", False, str(e))

    def test_large_file_validation(self):
        """Test file size limit (10MB)"""
        try:
            # Create a large image (simulate >10MB)
            large_data = b'x' * (11 * 1024 * 1024)  # 11MB
            files = {'file': ('large.png', large_data, 'image/png')}
            response = requests.post(f"{self.api_url}/process-document", files=files, timeout=30)
            success = response.status_code == 400
            details = f"Large file - Status: {response.status_code}"
            self.log_test("File Size Validation", success, details)
        except Exception as e:
            self.log_test("File Size Validation", False, str(e))

    def run_all_tests(self):
        """Run all backend tests"""
        print("🚀 Starting INVISIDATA Backend API Tests")
        print(f"Testing API at: {self.api_url}")
        print("=" * 50)

        # Test API health first
        if not self.test_api_health():
            print("❌ API is not accessible. Stopping tests.")
            return False

        # Test file validations
        self.test_large_file_validation()
        
        # Test main functionality
        result_data = self.test_file_upload_validation()
        file_id = self.test_pii_detection(result_data)
        self.test_download_functionality(file_id)
        self.test_invalid_download()

        # Print summary
        print("\n" + "=" * 50)
        print(f"📊 Test Summary: {self.tests_passed}/{self.tests_run} tests passed")
        
        if self.tests_passed == self.tests_run:
            print("🎉 All tests passed!")
            return True
        else:
            print("⚠️  Some tests failed. Check details above.")
            return False

def main():
    tester = PIIProtectionAPITester()
    success = tester.run_all_tests()
    return 0 if success else 1

if __name__ == "__main__":
    sys.exit(main())