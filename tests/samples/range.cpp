#include <iostream>
#include <vector>
using namespace std;

void twice(vector<int>& items) {
    for (int& x : items) x += x;
}

int main() {
    vector<int> a{1, 2, 3, 4};
    twice(a);
    for (int copy : a) copy += 1;
    int sum = 0;
    for (const int& value : a) sum += value;
    int stride = 2;
    for (int i = 0; i < a.size(); i += stride) {
        if (i == 0) continue;
        sum += a[i];
    }
    for (int j = 3; j >= 0; j -= 1) sum -= a[j];
    vector<int> empty;
    for (auto x : empty) sum += x;
    cout << sum << '\n';
}
